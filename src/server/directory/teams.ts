/**
 * Teams (US4; FR-014 to FR-016): the list and detail, creating, renaming and deleting teams, and their members. A
 * team's roles are feature 004's assignments with the team as principal. Teams the identity provider manages refuse
 * membership changes here; their roles still work.
 */
import "server-only";

import { and, count, eq, ilike, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments, roles } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, users } from "../../db/schema/identity";
import { teamMembers, teams } from "../../db/schema/teams";
import { type Access, ensureReady } from "../authz/access";
import {
  type AdminActor,
  actorFor,
  checkExemptRoles,
  checkGrants,
  checkLiftedDenies,
  freshBundle,
  requireAllowed,
  rulesOfRole,
} from "../authz/admin";
import {
  actorOfIdentity,
  decodeCursor,
  directoryOfAccess,
  encodeCursor,
  invalidMessage,
  managed,
  notFound,
  orgOfAccess,
  pageSize,
  parse,
  recordChange,
  stale,
  taken,
} from "./common";
import { pictureUrl } from "./images";
import type { DirectoryInternals } from "./internals";
import { isManagedTeam, managedTeams } from "./managed";

export type TeamRow = {
  id: string;
  name: string;
  description: string | null;
  members: number;
  managed: boolean;
  base: string;
};
export type TeamDetail = TeamRow & {
  people: { id: string; name: string; email: string; image: string | null }[];
  roles: { assignmentId: string; roleId: string; name: string; appId: string | null; appName: string | null }[];
};

const name = z.string().trim().min(1, "Enter a name.").max(200);
const description = z.string().trim().max(1000).nullable().optional();
const isUniqueViolation = (error: unknown) =>
  (error as { code?: string }).code === "23505" || (error as { cause?: { code?: string } }).cause?.code === "23505";
const takenName = (value: string) => taken("name", `Another team in this org is already called ${value}.`);

async function teamRow(db: CorePlatformDatabase, orgId: string, id: string, lock = false) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const query = db
    .select()
    .from(teams)
    .where(and(eq(teams.id, id), eq(teams.orgId, orgId), isNull(teams.removedAt)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

export async function listTeams(
  access: Access,
  input: { q?: string | undefined; cursor?: string | null | undefined; limit?: number | undefined } = {},
) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:team:read");
  const size = pageSize(input.limit);
  const after = decodeCursor<[string, string]>(input.cursor);
  const q = input.q?.trim();
  const found = await internals.db
    .select({ team: teams, members: count(teamMembers.id) })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .where(
      and(
        eq(teams.orgId, orgId),
        isNull(teams.removedAt),
        q ? ilike(teams.name, `%${q}%`) : undefined,
        after ? sql`(lower(${teams.name}), ${teams.id}::text) > (${after[0]}, ${after[1]})` : undefined,
      ),
    )
    .groupBy(teams.id)
    .orderBy(sql`lower(${teams.name})`, teams.id)
    .limit(size + 1);
  const page = found.slice(0, size);
  const managedIds = await managedTeams(
    internals.db,
    page.map((row) => row.team.id),
  );
  const last = page.at(-1);
  return {
    items: page.map(
      (row): TeamRow => ({
        id: row.team.id,
        name: row.team.name,
        description: row.team.description,
        members: row.members,
        managed: managedIds.has(row.team.id),
        base: row.team.updatedAt.toISOString(),
      }),
    ),
    next: found.length > size && last ? encodeCursor([last.team.name.toLowerCase(), last.team.id]) : null,
  };
}

async function detail(
  internals: DirectoryInternals,
  orgId: string,
  team: typeof teams.$inferSelect,
): Promise<TeamDetail> {
  const people = await internals.db
    .select({ id: users.id, name: users.name, email: users.email, image: users.image })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, team.id))
    .orderBy(sql`lower(${users.name})`);
  const held = await internals.db
    .select({
      assignmentId: roleAssignments.id,
      roleId: roles.id,
      name: roles.name,
      appId: apps.id,
      appName: apps.name,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .leftJoin(apps, eq(apps.id, roleAssignments.appId))
    .where(and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.teamId, team.id)))
    .orderBy(roles.name);
  const { secret, baseURL } = internals.environment;
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    members: people.length,
    managed: await isManagedTeam(internals.db, team.id),
    base: team.updatedAt.toISOString(),
    people: people.map((person) => ({ ...person, image: pictureUrl(secret, baseURL, person.image) })),
    roles: held,
  };
}

export async function getTeam(access: Access, input: { id: string }): Promise<TeamDetail> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:team:read");
  const team = await teamRow(internals.db, orgId, input.id);
  if (!team) throw notFound();
  return detail(internals, orgId, team);
}

const createInput = z.object({ name, description });

export async function createTeam(access: Access, input: z.input<typeof createInput>): Promise<TeamDetail> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:team:manage");
  const data = parse(createInput, input);
  try {
    const team = await internals.db.transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      const [row] = await db
        .insert(teams)
        .values({ orgId, name: data.name, description: data.description ?? null })
        .returning();
      if (!row) throw new Error("The team wasn't stored");
      await recordChange(db, {
        action: "platform:team:created",
        orgId,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::Team",
        resourceId: row.id,
        details: { name: row.name },
      });
      return row;
    });
    return detail(internals, orgId, team);
  } catch (error) {
    if (isUniqueViolation(error)) throw takenName(data.name);
    throw error;
  }
}

const updateInput = z.object({ id: z.string(), name: name.optional(), description, base: z.string() });

export async function updateTeam(access: Access, input: z.input<typeof updateInput>): Promise<TeamDetail> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:team:manage");
  const data = parse(updateInput, input);
  try {
    const team = await internals.db.transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      const row = await teamRow(db, orgId, data.id, true);
      if (!row) throw notFound();
      if (row.updatedAt.toISOString() !== data.base) throw stale();
      const changes = {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
      };
      const [updated] = await db.update(teams).set(changes).where(eq(teams.id, row.id)).returning();
      if (!updated) throw stale();
      await recordChange(db, {
        action: "platform:team:updated",
        orgId,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::Team",
        resourceId: row.id,
        details: { before: { name: row.name, description: row.description }, after: changes },
      });
      return updated;
    });
    return detail(internals, orgId, team);
  } catch (error) {
    if (isUniqueViolation(error)) throw takenName(data.name ?? "");
    throw error;
  }
}

/** Deletes a team: its members lose the access it gave on their next request; its history stays (FR-014). */
export async function removeTeam(access: Access, input: { id: string; base: string }): Promise<void> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:team:manage");
  if (await isManagedTeam(internals.db, input.id))
    throw managed("Your identity provider manages this team. Remove it there.");
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const row = await teamRow(db, orgId, input.id, true);
    if (!row) throw notFound();
    if (row.updatedAt.toISOString() !== input.base) throw stale();
    await db.update(teams).set({ removedAt: new Date() }).where(eq(teams.id, row.id));
    await recordChange(db, {
      action: "platform:team:removed",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Team",
      resourceId: row.id,
      details: { name: row.name },
    });
  });
}

const membersInput = z.object({ id: z.string(), userIds: z.array(z.uuid()).min(1).max(100) });

/**
 * Refuses adding people to a team that holds access the admin doesn't: joining a team gives its roles, so it follows
 * the same rule, checks and wording as assigning those roles. Org Owners, holders of platform:role:grant-any and the
 * operator skip it, as they do when assigning roles.
 */
async function teamExceeds(
  actor: AdminActor,
  db: CorePlatformDatabase,
  orgId: string,
  teamId: string,
  change: "join" | "leave" = "join",
) {
  if (actor.kind === "operator") return;
  const held = await db
    .select({ roleId: roleAssignments.roleId, appId: roleAssignments.appId })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.teamId, teamId)));
  if (held.length === 0) return;
  await ensureReady(actor.internals);
  const bundle = await freshBundle(actor.internals, db, orgId);
  const grants = [];
  for (const assignment of held) {
    grants.push({ rules: await rulesOfRole(db, assignment.roleId), scope: assignment.appId });
  }
  // Leaving a team takes its Deny rules off the person, which gives what they withheld.
  if (change === "leave") return checkLiftedDenies(actor, db, bundle, grants);
  await checkGrants(actor, db, bundle, grants);
  await checkExemptRoles(
    actor,
    db,
    orgId,
    held.map((assignment) => assignment.roleId),
  );
}

export async function addTeamMembers(access: Access, input: z.input<typeof membersInput>): Promise<TeamDetail> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const actor = actorFor(access);
  await requireAllowed(actor, "platform:team:manage");
  const data = parse(membersInput, input);
  if (await isManagedTeam(internals.db, data.id)) {
    throw managed("Your identity provider manages this team's members. Change them there.");
  }
  const team = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const row = await teamRow(db, orgId, data.id, true);
    if (!row) throw notFound();
    await teamExceeds(actor, db, orgId, row.id);
    const members = await db
      .select({ userId: orgMembers.userId })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), inArray(orgMembers.userId, data.userIds)));
    if (members.length !== new Set(data.userIds).size)
      throw invalidMessage("Only members of this org can join its teams.");
    const added = await db
      .insert(teamMembers)
      .values(data.userIds.map((userId) => ({ teamId: row.id, orgId, userId })))
      .onConflictDoNothing()
      .returning({ userId: teamMembers.userId });
    for (const member of added) {
      await recordChange(db, {
        action: "platform:team:member-added",
        orgId,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::Team",
        resourceId: row.id,
        details: { userId: member.userId },
      });
    }
    return row;
  });
  return detail(internals, orgId, team);
}

export async function removeTeamMember(access: Access, input: { id: string; userId: string }): Promise<TeamDetail> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const actor = actorFor(access);
  await requireAllowed(actor, "platform:team:manage");
  if (await isManagedTeam(internals.db, input.id)) {
    throw managed("Your identity provider manages this team's members. Change them there.");
  }
  const team = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const row = await teamRow(db, orgId, input.id, true);
    if (!row || !z.uuid().safeParse(input.userId).success) throw notFound();
    await teamExceeds(actor, db, orgId, row.id, "leave");
    const removed = await db
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, row.id), eq(teamMembers.userId, input.userId)))
      .returning({ id: teamMembers.id });
    if (removed.length === 0) throw notFound();
    await recordChange(db, {
      action: "platform:team:member-removed",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Team",
      resourceId: row.id,
      details: { userId: input.userId },
    });
    return row;
  });
  return detail(internals, orgId, team);
}
