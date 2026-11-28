/**
 * The org's members (US1; research R7): the list with invitations, member detail, suspension, reactivation, removal
 * and leaving. Suspension keeps roles and team memberships; removal deletes the membership, which cascades to them
 * through feature 002's foreign keys, as SCIM deactivation does. Neither may leave the org without an owner or someone
 * able to manage access (feature 004's lockout rule).
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments } from "../../db/schema/access";
import { orgMembers } from "../../db/schema/identity";
import type { RequestIdentity } from "../auth/identity";
import { type Access, ensureReady } from "../authz/access";
import {
  type AdminActor,
  actorFor,
  checkGrants,
  checkLockout,
  freshBundle,
  requireAllowed,
  rulesOfRole,
} from "../authz/admin";
import { lockOrg } from "../authz/grants";
import type { AuthzBundle } from "../authz/snapshot";
import { seatsOf } from "../license/seats";
import {
  actorOfIdentity,
  decodeCursor,
  directoryOfAccess,
  encodeCursor,
  managed,
  notFound,
  orgOfAccess,
  pageSize,
  parse,
  recordChange,
  stale,
  userOf,
} from "./common";
import type { CorePlatformDirectory } from "./create-directory";
import { pictureUrl } from "./images";
import { type DirectoryInternals, directoryForAuth, directoryInternalsOf } from "./internals";
import { recordExpiries } from "./invitations";
import { isManagedMember, managedMembers } from "./managed";

export type MemberRole = {
  roleId: string;
  name: string;
  appId: string | null;
  appName: string | null;
  via: "direct" | "team";
  teamName?: string;
};

export type MemberRow = {
  kind: "member" | "invitation";
  /** The user id for a member, the invitation id for an invitation. */
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  status: "active" | "suspended" | "invited" | "expired" | "email-failed";
  teams: { id: string; name: string }[];
  roles: MemberRole[];
  managed: boolean;
  lastActiveAt: string | null;
  /** Send back unchanged with a change, to refuse it if the record changed meanwhile (FR-029). */
  base: string;
  invitation?: {
    invitedBy: string | null;
    sourceAppId: string | null;
    expiresAt: string;
    skippedRoles: { roleId: string; appId: string | null; reason: string }[];
  };
};

const listInput = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["active", "suspended", "invited"]).optional(),
  teamId: z.uuid().optional(),
  roleId: z.uuid().optional(),
  cursor: z.string().max(500).nullable().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

type Row = {
  kind: "member" | "invitation";
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  status: string;
  sort: string;
  last_active_at: Date | string | null;
  invited_by: string | null;
  source_app_id: string | null;
  expires_at: Date | string | null;
  skipped_roles: unknown;
  roles: unknown;
};

const iso = (value: Date | string | null) => (value ? new Date(value).toISOString() : null);

/** Last activity in the org (FR-006): switching in, a session used while it was current, or a personal token use. */
const LAST_ACTIVE = sql`greatest(
  m.last_used_at,
  (select max(s.updated_at) from core_platform.sessions s where s.user_id = u.id and s.active_org_id = m.org_id),
  (select max(k.last_used_at) from core_platform.api_keys k where k.user_id = u.id and k.org_id = m.org_id))`;

/** `in (...)` for a non-empty list of ids. Drizzle's sql template would otherwise send an array as a row. */
const ids = (values: string[]) =>
  sql.join(
    values.map((value) => sql`${value}::uuid`),
    sql`, `,
  );

async function rows<T>(db: CorePlatformDatabase, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

/** One page of members and pending invitations, keyset-paged, with no totals (FR-006). */
export async function listMembers(access: Access, input: z.input<typeof listInput> = {}) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:user:read");
  const data = parse(listInput, input);
  await recordExpiries(internals.db, orgId);
  const size = pageSize(data.limit);
  const after = decodeCursor<[string, string]>(data.cursor);
  const like = data.q ? `%${data.q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%` : null;
  const members = data.status !== "invited";
  const invites = !data.status || data.status === "invited";
  const query = sql`
    select * from (
      select 'member' as kind, u.id::text as id, u.name, u.email, u.image, m.status,
        lower(coalesce(nullif(u.name, ''), u.email)) || ' ' || lower(u.email) as sort,
        ${LAST_ACTIVE} as last_active_at,
        null::uuid as invited_by, null::uuid as source_app_id, null::timestamptz as expires_at,
        null::jsonb as skipped_roles, null::jsonb as roles
      from core_platform.org_members m
      join core_platform.users u on u.id = m.user_id and u.removed_at is null
      where m.org_id = ${orgId} and ${members}
        and (${data.status ?? null}::text is null or m.status = ${data.status ?? null})
        and (${like}::text is null or u.name ilike ${like} or u.email ilike ${like})
        and (${data.teamId ?? null}::uuid is null or exists (
          select 1 from core_platform.team_members tm
          join core_platform.teams t on t.id = tm.team_id and t.removed_at is null
          where tm.team_id = ${data.teamId ?? null} and tm.user_id = u.id))
        and (${data.roleId ?? null}::uuid is null or exists (
          select 1 from core_platform.role_assignments a
          where a.org_id = m.org_id and a.role_id = ${data.roleId ?? null}
            and (a.user_id = u.id or a.team_id in (
              select tm.team_id from core_platform.team_members tm where tm.user_id = u.id))))
      union all
      select 'invitation', i.id::text, null, i.email, null,
        case when i.expires_at <= now() then 'expired' when i.email_failed_at is not null then 'email-failed'
          else 'invited' end,
        i.email_key || ' ' || i.email_key,
        null, i.invited_by, i.source_app_id, i.expires_at, i.skipped_roles, i.roles
      from core_platform.invitations i
      where i.org_id = ${orgId} and ${invites} and ${data.teamId ?? null}::uuid is null
        and i.accepted_at is null and i.revoked_at is null and i.replaced_at is null
        and (${like}::text is null or i.email ilike ${like})
        and (${data.roleId ?? null}::uuid is null
          or jsonb_path_exists(i.roles, '$[*] ? (@.roleId == $role)', jsonb_build_object('role', ${data.roleId ?? null}::text)))
    ) entries
    where ${after === null} or (entries.sort, entries.id) > (${after?.[0] ?? ""}, ${after?.[1] ?? ""})
    order by entries.sort, entries.id
    limit ${size + 1}`;
  const found = await rows<Row>(internals.db, query);
  const page = found.slice(0, size);
  const items = await describeRows(internals, orgId, page);
  const last = page.at(-1);
  return { items, next: found.length > size && last ? encodeCursor([last.sort, last.id]) : null };
}

async function describeRows(internals: DirectoryInternals, orgId: string, page: Row[]): Promise<MemberRow[]> {
  const userIds = page.filter((row) => row.kind === "member").map((row) => row.id);
  const teamRows =
    userIds.length > 0
      ? await rows<{ user_id: string; id: string; name: string }>(
          internals.db,
          sql`select tm.user_id::text, t.id::text, t.name from core_platform.team_members tm
              join core_platform.teams t on t.id = tm.team_id and t.removed_at is null
              where tm.org_id = ${orgId} and tm.user_id in (${ids(userIds)}) order by lower(t.name)`,
        )
      : [];
  const roleRows =
    userIds.length > 0
      ? await rows<{
          user_id: string;
          role_id: string;
          name: string;
          app_id: string | null;
          app_name: string | null;
          via: "direct" | "team";
          team_name: string | null;
        }>(
          internals.db,
          sql`select a.user_id::text as user_id, r.id::text as role_id, r.name, a.app_id::text, ap.name as app_name,
                'direct' as via, null as team_name
              from core_platform.role_assignments a join core_platform.roles r on r.id = a.role_id
              left join core_platform.apps ap on ap.id = a.app_id
              where a.org_id = ${orgId} and a.user_id in (${ids(userIds)}) and (ap.id is null or ap.removed_at is null)
              union all
              select tm.user_id::text, r.id::text, r.name, a.app_id::text, ap.name, 'team', t.name
              from core_platform.team_members tm
              join core_platform.teams t on t.id = tm.team_id and t.removed_at is null
              join core_platform.role_assignments a on a.team_id = t.id
              join core_platform.roles r on r.id = a.role_id
              left join core_platform.apps ap on ap.id = a.app_id
              where tm.org_id = ${orgId} and tm.user_id in (${ids(userIds)}) and (ap.id is null or ap.removed_at is null)
              order by 3`,
        )
      : [];
  const invitedRoles = page.flatMap((row) =>
    row.kind === "invitation" ? ((row.roles as { roleId: string; appId: string | null }[]) ?? []) : [],
  );
  const names =
    invitedRoles.length > 0
      ? await rows<{ id: string; name: string }>(
          internals.db,
          sql`select id::text, name from core_platform.roles where id in (${ids(invitedRoles.map((r) => r.roleId))})
              union all select id::text, name from core_platform.apps where id in (${ids([...invitedRoles.flatMap((r) => (r.appId ? [r.appId] : [])), "00000000-0000-0000-0000-000000000000"])})`,
        )
      : [];
  const nameOf = new Map(names.map((row) => [row.id, row.name]));
  const managedIds = await managedMembers(internals.db, orgId, userIds);
  const { secret, baseURL } = internals.environment;
  return page.map((row): MemberRow => {
    if (row.kind === "invitation") {
      const entries = (row.roles as { roleId: string; appId: string | null }[]) ?? [];
      return {
        kind: "invitation",
        id: row.id,
        name: null,
        email: row.email,
        image: null,
        status: row.status as MemberRow["status"],
        teams: [],
        roles: entries.map((entry) => ({
          roleId: entry.roleId,
          name: nameOf.get(entry.roleId) ?? "Removed role",
          appId: entry.appId,
          appName: entry.appId ? (nameOf.get(entry.appId) ?? null) : null,
          via: "direct",
        })),
        managed: false,
        lastActiveAt: null,
        base: row.status,
        invitation: {
          invitedBy: row.invited_by,
          sourceAppId: row.source_app_id,
          expiresAt: iso(row.expires_at) ?? "",
          skippedRoles: (row.skipped_roles as { roleId: string; appId: string | null; reason: string }[] | null) ?? [],
        },
      };
    }
    return {
      kind: "member",
      id: row.id,
      name: row.name,
      email: row.email,
      image: pictureUrl(secret, baseURL, row.image),
      status: row.status as MemberRow["status"],
      teams: teamRows.filter((team) => team.user_id === row.id).map((team) => ({ id: team.id, name: team.name })),
      roles: roleRows
        .filter((role) => role.user_id === row.id)
        .map((role) => ({
          roleId: role.role_id,
          name: role.name,
          appId: role.app_id,
          appName: role.app_name,
          via: role.via,
          ...(role.team_name ? { teamName: role.team_name } : {}),
        })),
      managed: managedIds.has(row.id),
      lastActiveAt: iso(row.last_active_at),
      base: row.status,
    };
  });
}

const uuid = z.uuid();

export async function getMember(access: Access, input: { userId: string }): Promise<MemberRow> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:user:read");
  if (!uuid.safeParse(input.userId).success) throw notFound();
  const found = await rows<Row>(
    internals.db,
    sql`select 'member' as kind, u.id::text as id, u.name, u.email, u.image, m.status, '' as sort,
          ${LAST_ACTIVE} as last_active_at, null as invited_by, null as source_app_id, null as expires_at,
          null as skipped_roles, null as roles
        from core_platform.org_members m join core_platform.users u on u.id = m.user_id and u.removed_at is null
        where m.org_id = ${orgId} and m.user_id = ${input.userId}`,
  );
  const [row] = await describeRows(internals, orgId, found);
  if (!row) throw notFound();
  return row;
}

/** The bundle as it would be after a member is suspended or removed, for the lockout rule. */
function without(bundle: AuthzBundle, userId: string, removing: boolean): AuthzBundle {
  return {
    ...bundle,
    assignments: removing ? bundle.assignments.filter((assignment) => assignment.user !== userId) : bundle.assignments,
    teams: removing
      ? Object.fromEntries(
          Object.entries(bundle.teams).map(([team, members]) => [team, members.filter((id) => id !== userId)]),
        )
      : bundle.teams,
    disabled: { ...bundle.disabled, users: [...bundle.disabled.users, userId] },
  };
}

type Change = "suspend" | "reactivate" | "remove" | "leave";

async function changeMembership(
  internals: DirectoryInternals,
  orgId: string,
  userId: string,
  change: Change,
  input: {
    base?: string;
    actor: Parameters<typeof recordChange>[1]["actor"];
    /** The admin suspending or removing someone else, checked against the target's own administrative access. */
    admin?: AdminActor;
  },
) {
  if (!uuid.safeParse(userId).success) throw notFound();
  if (await isManagedMember(internals.db, orgId, userId)) {
    throw managed("Your identity provider manages this person's membership. Change it there.");
  }
  await ensureReady(internals.authz);
  let released: string[] = [];
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const [member] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
      .for("update");
    if (!member) throw notFound();
    if (input.base !== undefined && input.base !== member.status) throw stale();
    if (change === "suspend" && member.status !== "active") throw stale();
    if (change === "reactivate" && member.status !== "suspended") throw stale();
    if (change !== "reactivate") {
      const bundle = await freshBundle(internals.authz, db, orgId);
      // Managing people doesn't reach above yourself: an admin can't suspend or remove someone whose roles manage the
      // platform in ways the admin couldn't grant, such as a User Admin acting on an Org Owner. Roles for a product's
      // modules don't count, or nobody but their holders could manage ordinary members.
      if (input.admin) {
        const held = await db
          .select({ roleId: roleAssignments.roleId, appId: roleAssignments.appId })
          .from(roleAssignments)
          .where(and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.userId, userId)));
        const grants = [];
        for (const assignment of held) {
          const rules = (await rulesOfRole(db, assignment.roleId)).filter(
            (rule) => rule.module === "platform" || rule.module === "*",
          );
          if (rules.length > 0) grants.push({ rules, scope: assignment.appId });
        }
        if (grants.length > 0) await checkGrants(input.admin, db, bundle, grants);
      }
      checkLockout(without(bundle, userId, change !== "suspend"));
    }
    if (change === "suspend" || change === "reactivate") {
      await db
        .update(orgMembers)
        .set({ status: change === "suspend" ? "suspended" : "active" })
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
    } else {
      // Feature 009 (research R8): the cascade releases the person's seats; this change's record lists them.
      released = await seatsOf(db, orgId, userId);
      await db.delete(orgMembers).where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
    }
    // Sessions keep this as their current org until their next request, which finds the membership gone, drops it
    // and tells the person why (feature 003's identity resolution, FR-025).
    const action = { suspend: "suspended", reactivate: "reactivated", remove: "removed", leave: "left" }[change];
    await recordChange(db, {
      action: `platform:member:${action}`,
      orgId,
      actor: input.actor,
      resourceType: "platform::User",
      resourceId: userId,
      ...(released.length ? { details: { releasedSeats: released } } : {}),
    });
  });
}

const changeInput = z.object({ userId: z.string(), base: z.string().max(20) });

export async function suspendMember(access: Access, input: z.input<typeof changeInput>) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const admin = actorFor(access);
  await requireAllowed(admin, "platform:user:manage");
  const data = parse(changeInput, input);
  await changeMembership(internals, orgId, data.userId, "suspend", {
    base: data.base,
    actor: actorOfIdentity(access.identity),
    admin,
  });
  return getMember(access, { userId: data.userId });
}

export async function reactivateMember(access: Access, input: z.input<typeof changeInput>) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:user:manage");
  const data = parse(changeInput, input);
  await changeMembership(internals, orgId, data.userId, "reactivate", {
    base: data.base,
    actor: actorOfIdentity(access.identity),
  });
  return getMember(access, { userId: data.userId });
}

export async function removeMember(access: Access, input: z.input<typeof changeInput>): Promise<void> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const admin = actorFor(access);
  await requireAllowed(admin, "platform:user:manage");
  const data = parse(changeInput, input);
  await changeMembership(internals, orgId, data.userId, "remove", {
    base: data.base,
    actor: actorOfIdentity(access.identity),
    admin,
  });
}

/** The person leaves their current org (constitution Principle II v1.4.0: their own membership). */
export async function leaveOrg(identity: RequestIdentity, directory: CorePlatformDirectory): Promise<void> {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  if (!identity.orgId) throw notFound();
  await changeMembership(internals, identity.orgId, person.id, "leave", { actor: actorOfIdentity(identity) });
}
