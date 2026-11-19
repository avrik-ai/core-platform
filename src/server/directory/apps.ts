/**
 * Apps (US2; FR-010 to FR-013): the list, creating Apps with their modules and their creator as App Admin, the General
 * tab's details, removal, the Members tab, and searching people to add. App members are the principals with a role
 * in the App or for the whole org; there's no separate membership list.
 */
import "server-only";

import { and, eq, ilike, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roles } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { SLUG_PATTERN } from "../../db/schema/columns";
import { orgMembers, users } from "../../db/schema/identity";
import { type Access, ensureReady, paginateAuthorized } from "../authz/access";
import { actorFor, assignRoleAs, requireAllowed } from "../authz/admin";
import { builtinId } from "../authz/builtins";
import type { ResourceRef } from "../authz/declarations";
import { lockOrg } from "../authz/grants";
import { refuseOverAppLimit } from "../license/seats";
import {
  actorOfIdentity,
  decodeCursor,
  directoryOfAccess,
  encodeCursor,
  invalidMessage,
  notFound,
  orgOfAccess,
  pageSize,
  parse,
  recordChange,
  refuseOrgSlugAsApp,
  refuseReservedSlug,
  stale,
  taken,
} from "./common";
import { pictureUrl } from "./images";
import { defaultsFor, entitledModules } from "./modules";

export type AppRow = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  modules: string[];
  /** Send back unchanged with a change (FR-029). */
  base: string;
};

const name = z.string().trim().min(1, "Enter a name.").max(200);
const slug = z
  .string()
  .trim()
  .regex(
    new RegExp(SLUG_PATTERN),
    "Use 2 to 63 lowercase letters, digits and hyphens, starting with a letter or digit.",
  );
const description = z.string().trim().max(1000).nullable().optional();

const toRow = (app: typeof apps.$inferSelect): AppRow => ({
  id: app.id,
  name: app.name,
  slug: app.slug,
  description: app.description,
  modules: app.enabledModules,
  base: app.updatedAt.toISOString(),
});

const appRef = (id: string): ResourceRef => ({ type: "platform::App", id });
const isUniqueViolation = (error: unknown) =>
  (error as { code?: string; cause?: { code?: string } }).code === "23505" ||
  (error as { cause?: { code?: string } }).cause?.code === "23505";

async function liveApp(db: CorePlatformDatabase, orgId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const [app] = await db
    .select()
    .from(apps)
    .where(and(eq(apps.id, id), eq(apps.orgId, orgId), isNull(apps.removedAt)));
  return app;
}

/** The org's Apps the caller may see: scoped in SQL to the org, then batch-checked (constitution Principle II). */
export async function listApps(
  access: Access,
  input: { q?: string | undefined; cursor?: string | null | undefined; limit?: number | undefined } = {},
) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const q = input.q?.trim();
  return paginateAuthorized({
    access,
    action: "platform:app:read",
    pageSize: pageSize(input.limit),
    cursor: input.cursor ?? null,
    toResource: (app: AppRow) => ({ type: "platform::App", id: app.id }),
    fetch: async (cursor, limit) => {
      const after = decodeCursor<[string, string]>(cursor);
      const found = await internals.db
        .select()
        .from(apps)
        .where(
          and(
            eq(apps.orgId, orgId),
            isNull(apps.removedAt),
            q ? or(ilike(apps.name, `%${q}%`), ilike(apps.slug, `%${q}%`)) : undefined,
            after ? sql`(lower(${apps.name}), ${apps.id}::text) > (${after[0]}, ${after[1]})` : undefined,
          ),
        )
        .orderBy(sql`lower(${apps.name})`, apps.id)
        .limit(limit + 1);
      const page = found.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(toRow),
        next: found.length > limit && last ? encodeCursor([last.name.toLowerCase(), last.id]) : null,
      };
    },
  });
}

export async function getApp(access: Access, input: { id: string }): Promise<AppRow> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:read", appRef(input.id));
  const app = await liveApp(internals.db, orgId, input.id);
  if (!app) throw notFound();
  return toRow(app);
}

const createInput = z.object({ name, slug, description, modules: z.array(z.string().max(64)).max(100).default([]) });

/** Creates an App with the chosen modules, each with its defaults, and makes the creator its App Admin (FR-010). */
export async function createApp(access: Access, input: z.input<typeof createInput>): Promise<AppRow> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:create");
  const data = parse(createInput, input);
  refuseReservedSlug(internals, "app", data.slug);
  await refuseOrgSlugAsApp(internals, orgId, data.slug);
  await ensureReady(internals.authz);
  const entitled = await entitledModules(internals.db, internals, orgId);
  for (const moduleId of data.modules) {
    const module = internals.modules.get(moduleId);
    if (!module) throw invalidMessage(`There's no module called ${moduleId} in this console.`);
    if (!entitled.has(moduleId)) throw invalidMessage(`Your org isn't licensed for ${module.label}.`);
  }
  try {
    return await internals.db.transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      await lockOrg(db, orgId);
      // Feature 009: the App limit for each paid module the App starts with, inside the transaction (FR-033).
      for (const moduleId of new Set(data.modules)) {
        const module = internals.modules.get(moduleId);
        if (module?.licensed) await refuseOverAppLimit(db, orgId, module, null);
      }
      const config: Record<string, unknown> = {};
      for (const moduleId of data.modules) {
        const module = internals.modules.get(moduleId);
        if (module) config[moduleId] = defaultsFor(module);
      }
      const [app] = await db
        .insert(apps)
        .values({
          orgId,
          name: data.name,
          slug: data.slug,
          description: data.description ?? null,
          enabledModules: [...new Set(data.modules)].sort(),
          moduleConfig: config,
        })
        .returning();
      if (!app) throw new Error("The App wasn't stored");
      await recordChange(db, {
        action: "platform:app:created",
        orgId,
        appId: app.id,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::App",
        resourceId: app.id,
        details: { name: app.name, slug: app.slug, modules: app.enabledModules },
      });
      if (access.identity.principal.type === "user") {
        // The platform's own rule (FR-010), so the creator's granting limit doesn't apply; audited as the creator.
        await assignRoleAs(
          { kind: "operator", internals: internals.authz, orgId },
          {
            roleId: builtinId("role", "platform:app-admin"),
            principal: { type: "user", id: access.identity.principal.userId },
            appId: app.id,
          },
          {
            tx: db,
            auditAs: { actor: actorOfIdentity(access.identity), source: "console" },
            details: { reason: "app-creator" },
          },
        );
      }
      return toRow(app);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw taken("slug", `Another App in this org already uses the address ${data.slug}.`);
    throw error;
  }
}

const updateInput = z.object({
  id: z.string(),
  name: name.optional(),
  slug: slug.optional(),
  description,
  base: z.string(),
});

export async function updateApp(access: Access, input: z.input<typeof updateInput>): Promise<AppRow> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:manage", appRef(String(input.id)));
  const data = parse(updateInput, input);
  refuseReservedSlug(internals, "app", data.slug);
  await refuseOrgSlugAsApp(internals, orgId, data.slug);
  try {
    return await internals.db.transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      const [app] = await db
        .select()
        .from(apps)
        .where(and(eq(apps.id, data.id), eq(apps.orgId, orgId), isNull(apps.removedAt)))
        .for("update");
      if (!app) throw notFound();
      // Compared here, under the row lock: updated_at has microseconds, which a JavaScript date loses.
      if (app.updatedAt.toISOString() !== data.base) throw stale();
      const changes = {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.slug !== undefined ? { slug: data.slug } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
      };
      const [updated] = await db.update(apps).set(changes).where(eq(apps.id, app.id)).returning();
      if (!updated) throw stale();
      await recordChange(db, {
        action: "platform:app:updated",
        orgId,
        appId: app.id,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::App",
        resourceId: app.id,
        details: { before: { name: app.name, slug: app.slug, description: app.description }, after: changes },
      });
      return toRow(updated);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw taken("slug", `Another App in this org already uses the address ${data.slug}.`);
    throw error;
  }
}

/** Removes an App after its name is confirmed: everything in it is not found from the next request (FR-013). */
export async function removeApp(access: Access, input: { id: string; confirmName: string; base: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:manage", appRef(input.id));
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const app = await liveApp(db, orgId, input.id);
    if (!app) throw notFound();
    if (input.confirmName.trim() !== app.name) throw invalidMessage("Type the App's name exactly to remove it.");
    if (app.updatedAt.toISOString() !== input.base) throw stale();
    await db.update(apps).set({ removedAt: new Date() }).where(eq(apps.id, app.id));
    await recordChange(db, {
      action: "platform:app:removed",
      orgId,
      appId: app.id,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::App",
      resourceId: app.id,
      details: { name: app.name },
    });
  });
}

export type AppMemberRow = {
  principal: { type: "user" | "team" | "service_account"; id: string };
  name: string;
  email?: string;
  image: string | null;
  roles: { assignmentId: string; roleId: string; name: string; scope: "app" | "org" }[];
};

type MemberQueryRow = {
  principal_type: "user" | "team" | "service_account";
  principal_id: string;
  name: string;
  email: string | null;
  image: string | null;
  assignment_id: string;
  role_id: string;
  role_name: string;
  app_id: string | null;
};

/**
 * Everyone with a role in the App or for the whole org (FR-012), people first. Emails only for callers who may see the
 * directory or manage the App's members (FR-006a).
 */
export async function listAppMembers(
  access: Access,
  input: { id: string; cursor?: string | null | undefined; limit?: number | undefined },
) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:read", appRef(input.id));
  if (!(await liveApp(internals.db, orgId, input.id))) throw notFound();
  const showEmail =
    (await access.check("platform:member:manage", appRef(input.id))) ||
    (await access.check("platform:user:read", { type: "platform::Org" }));
  const size = pageSize(input.limit);
  const after = decodeCursor<[string, string]>(input.cursor);
  const result = (await internals.db.execute(sql`
    with holders as (
      select a.principal_type, coalesce(a.user_id, a.team_id, a.service_account_id)::text as principal_id,
        a.id::text as assignment_id, a.role_id::text, a.app_id::text
      from core_platform.role_assignments a
      where a.org_id = ${orgId} and (a.app_id = ${input.id} or a.app_id is null)
    ), named as (
      select h.*, coalesce(u.name, t.name, s.name) as name, u.email, u.image
      from holders h
      left join core_platform.users u on h.principal_type = 'user' and u.id::text = h.principal_id and u.removed_at is null
      left join core_platform.org_members m on m.user_id = u.id and m.org_id = ${orgId} and m.status = 'active'
      left join core_platform.teams t on h.principal_type = 'team' and t.id::text = h.principal_id and t.removed_at is null
      left join core_platform.service_accounts s on h.principal_type = 'service_account' and s.id::text = h.principal_id
        and s.removed_at is null
      where (h.principal_type = 'user' and m.id is not null) or t.id is not null or s.id is not null
    ), principals as (
      select distinct principal_type, principal_id, lower(name) || ' ' || principal_id as sort from named
      where ${after === null} or (lower(name) || ' ' || principal_id, principal_type) > (${after?.[0] ?? ""}, ${after?.[1] ?? ""})
      order by sort, principal_type limit ${size + 1}
    )
    select n.principal_type, n.principal_id, n.name, n.email, n.image, n.assignment_id, n.role_id, r.name as role_name,
      n.app_id
    from named n join principals p on p.principal_type = n.principal_type and p.principal_id = n.principal_id
    join core_platform.roles r on r.id::text = n.role_id
    order by p.sort, n.principal_type, r.name`)) as unknown as { rows: MemberQueryRow[] };
  const grouped = new Map<string, AppMemberRow & { sort: string }>();
  const { secret, baseURL } = internals.environment;
  for (const row of result.rows) {
    const key = `${row.principal_type}:${row.principal_id}`;
    let member = grouped.get(key);
    if (!member) {
      member = {
        principal: { type: row.principal_type, id: row.principal_id },
        name: row.name,
        ...(showEmail && row.email ? { email: row.email } : {}),
        image: pictureUrl(secret, baseURL, row.image),
        roles: [],
        sort: `${row.name.toLowerCase()} ${row.principal_id}`,
      };
      grouped.set(key, member);
    }
    member.roles.push({
      assignmentId: row.assignment_id,
      roleId: row.role_id,
      name: row.role_name,
      scope: row.app_id ? "app" : "org",
    });
  }
  const all = [...grouped.values()];
  const page = all.slice(0, size);
  const last = page.at(-1);
  return {
    items: page.map(({ sort: _sort, ...member }) => member),
    next: all.length > size && last ? encodeCursor([last.sort, last.principal.type]) : null,
  };
}

/** The roles that can be given in this App: built-in and custom roles not limited to the whole org. */
export async function listAppRoles(access: Access, input: { id: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:member:manage", appRef(input.id));
  if (!(await liveApp(internals.db, orgId, input.id))) throw notFound();
  const found = await internals.db
    .select({ id: roles.id, name: roles.name, scope: roles.scope, orgId: roles.orgId })
    .from(roles)
    .where(and(or(eq(roles.orgId, orgId), isNull(roles.orgId)), ne(roles.scope, "org")))
    .orderBy(sql`${roles.orgId} is null desc`, roles.name);
  return found.map((role) => ({ id: role.id, name: role.name, scope: role.scope, builtIn: role.orgId === null }));
}

/**
 * People, teams and service accounts to add to this App, by name (and email for people), only for those who may manage
 * its members (FR-006a, FR-012): at most 20, people first.
 */
export async function searchPeopleForApp(access: Access, input: { id: string; q: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:member:manage", appRef(input.id));
  if (!(await liveApp(internals.db, orgId, input.id))) throw notFound();
  const q = input.q.trim();
  if (q.length === 0) return [];
  const like = `%${q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
  const people = await internals.db
    .select({ id: users.id, name: users.name, email: users.email, image: users.image })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(
      and(
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.status, "active"),
        isNull(users.removedAt),
        or(ilike(users.name, like), ilike(users.email, like)),
      ),
    )
    .orderBy(sql`lower(${users.name})`)
    .limit(20);
  const others = (await internals.db.execute(sql`
    select 'team' as type, id::text, name from core_platform.teams
      where org_id = ${orgId} and removed_at is null and name ilike ${like}
    union all
    select 'service_account', id::text, name from core_platform.service_accounts
      where org_id = ${orgId} and removed_at is null and name ilike ${like}
    order by 3 limit 20`)) as unknown as { rows: { type: "team" | "service_account"; id: string; name: string }[] };
  const { secret, baseURL } = internals.environment;
  return [
    ...people.map((row) => ({ type: "user" as const, ...row, image: pictureUrl(secret, baseURL, row.image) })),
    ...others.rows.map((row) => ({ type: row.type, id: row.id, name: row.name, email: null, image: null })),
  ].slice(0, 20);
}
