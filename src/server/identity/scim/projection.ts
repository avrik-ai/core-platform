/**
 * The SCIM projection: what the plugin's directory tables say, made true of the org's members and teams through the
 * provisioning API. A SCIM request projects only the user or group it changed, after the plugin's transaction commits;
 * `core-platform scim reconcile` projects every one of an org's connections, as a repair. Both work out the changes
 * first, so a dry run can print them, and apply only those: the API audits every call, so nothing already true is
 * written again.
 *
 * - An active SCIM user is a member managed by its connection, with no roles; an inactive or deleted one isn't a member
 *   (`endMember` ends their sessions in the org, personal tokens and seats too).
 * - A SCIM group is a team managed by its connection, with its active users as members; a deleted group's team is
 *   removed. `team_scim_links` keeps which team a group became, so a renamed group keeps its team.
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { scimGroupMembers, scimGroups, scimTokens, scimUsers, teamScimLinks } from "../../../db/schema/scim";
import { services, verifiedRows } from "../services";
import { connectionOf } from "./connection";

export type ScimConnection = { id: string; orgId: string };

export type ProjectionChange =
  | { kind: "add-member"; userId: string; scimUserId: string }
  | { kind: "end-member"; userId: string; reason: "inactive" | "deleted" }
  | { kind: "sync-team"; scimGroupId: string; teamId: string | null; name: string; memberIds: string[] }
  | { kind: "remove-team"; scimGroupId: string; teamId: string };

/** The audit action each change is recorded as. */
const AUDIT = {
  "add-member": { action: "platform:scim:user-provisioned" },
  "end-member": { action: "platform:scim:user-deactivated" },
  "sync-team": { action: "platform:scim:group-synced" },
  "remove-team": { action: "platform:scim:group-synced" },
} as const;

const db = () => services().db;

/** Who manages each of these people's memberships of the org, for those who are members. */
async function memberships(orgId: string, userIds: string[]): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const rows = await db().execute<{ user_id: string; managed_by: string | null }>(
    sql`select user_id, managed_by from core_platform.org_members
        where org_id = ${orgId} and user_id in (${sql.join(
          userIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
  );
  return new Map(rows.rows.map((row) => [row.user_id, row.managed_by]));
}

/** What one SCIM user needs, or, without `scimUserId`'s row, what the connection's deleted users need. */
export async function userChanges(connection: ScimConnection, scimUserId: string): Promise<ProjectionChange[]> {
  const [row] = await db()
    .select({ userId: scimUsers.userId, active: scimUsers.active })
    .from(scimUsers)
    .where(and(eq(scimUsers.id, scimUserId), eq(scimUsers.connectionId, connection.id)));
  if (!row) return deletedUserChanges(connection);
  const managedBy = (await memberships(connection.orgId, [row.userId])).get(row.userId);
  const ours = connectionOf(connection.id);
  if (row.active) {
    if (managedBy === ours) return [];
    // A person (re)joining gets back the teams of the groups they're in.
    return [
      { kind: "add-member", userId: row.userId, scimUserId },
      ...(await groupChangesOfUser(connection, scimUserId)),
    ];
  }
  // Only a member this connection manages: a directory that sends someone as inactive who never joined through it,
  // such as the org's owner, doesn't end a membership the console or another connection gave them.
  return managedBy === ours ? [{ kind: "end-member", userId: row.userId, reason: "inactive" }] : [];
}

/** Members the connection manages whose SCIM user is gone or inactive. */
export async function deletedUserChanges(connection: ScimConnection): Promise<ProjectionChange[]> {
  const rows = await db().execute<{ user_id: string }>(
    sql`select m.user_id from core_platform.org_members m
        where m.org_id = ${connection.orgId} and m.managed_by = ${connectionOf(connection.id)}
          and not exists (select 1 from ${scimUsers} u
                          where u.connection_id = ${connection.id} and u.user_id = m.user_id and u.active)`,
  );
  return rows.rows.map((row) => ({ kind: "end-member", userId: row.user_id, reason: "deleted" }) as const);
}

async function groupChangesOfUser(connection: ScimConnection, scimUserId: string): Promise<ProjectionChange[]> {
  const groups = await db()
    .select({ groupId: scimGroupMembers.groupId })
    .from(scimGroupMembers)
    .where(eq(scimGroupMembers.scimUserId, scimUserId));
  const changes: ProjectionChange[] = [];
  for (const group of groups) changes.push(...(await groupChanges(connection, group.groupId, { force: true })));
  return changes;
}

/** The team a group became, if any. */
async function linkOf(connection: ScimConnection, scimGroupId: string) {
  const [link] = await db()
    .select({ teamId: teamScimLinks.teamId })
    .from(teamScimLinks)
    .where(and(eq(teamScimLinks.scimTokenId, connection.id), eq(teamScimLinks.scimGroupId, scimGroupId)));
  return link?.teamId ?? null;
}

/**
 * What one SCIM group needs, or, without the group's row, what the connection's deleted groups need. `force` syncs
 * the team even when it looks right, for a person about to rejoin: their team memberships come back with them.
 */
export async function groupChanges(
  connection: ScimConnection,
  scimGroupId: string,
  options: { force?: boolean } = {},
): Promise<ProjectionChange[]> {
  const [group] = await db()
    .select({ displayName: scimGroups.displayName })
    .from(scimGroups)
    .where(and(eq(scimGroups.id, scimGroupId), eq(scimGroups.connectionId, connection.id)));
  if (!group) return deletedGroupChanges(connection);
  const memberIds = (
    await db()
      .select({ userId: scimUsers.userId })
      .from(scimGroupMembers)
      .innerJoin(scimUsers, eq(scimUsers.id, scimGroupMembers.scimUserId))
      .where(and(eq(scimGroupMembers.groupId, scimGroupId), eq(scimUsers.active, true)))
  )
    .map((row) => row.userId)
    .sort();
  const name = group.displayName.trim().slice(0, 200) || "SCIM group";
  const teamId = await linkOf(connection, scimGroupId);
  const change: ProjectionChange = { kind: "sync-team", scimGroupId, teamId, name, memberIds };
  if (!teamId || options.force) return [change];
  const team = await db().execute<{ name: string; managed_by: string | null; removed: boolean }>(
    sql`select name, managed_by, removed_at is not null as removed from core_platform.teams where id = ${teamId}`,
  );
  const current = team.rows[0];
  if (!current || current.removed || current.managed_by !== connectionOf(connection.id)) return [change];
  if (current.name !== name && !current.name.startsWith(`${name} (`)) return [change];
  const members = (
    await db().execute<{ user_id: string }>(
      sql`select user_id from core_platform.team_members where team_id = ${teamId} order by user_id`,
    )
  ).rows.map((row) => row.user_id);
  // Only people who are members of the org can be on its teams.
  const wanted = [...(await memberships(connection.orgId, memberIds)).keys()].sort();
  return members.join(",") === wanted.join(",") ? [] : [change];
}

/** Teams whose group the connection no longer has. */
export async function deletedGroupChanges(connection: ScimConnection): Promise<ProjectionChange[]> {
  const rows = await db().execute<{ team_id: string; scim_group_id: string }>(
    sql`select l.team_id, l.scim_group_id from ${teamScimLinks} l
        where l.scim_token_id = ${connection.id}
          and not exists (select 1 from ${scimGroups} g where g.id = l.scim_group_id and g.connection_id = ${connection.id})`,
  );
  return rows.rows.map(
    (row) => ({ kind: "remove-team", scimGroupId: row.scim_group_id, teamId: row.team_id }) as const,
  );
}

/** Applies changes through the provisioning API, in order. */
export async function applyChanges(connection: ScimConnection, changes: ProjectionChange[]): Promise<void> {
  const { provisioning } = services();
  const managedBy = connectionOf(connection.id);
  for (const change of changes) {
    const audit = AUDIT[change.kind];
    switch (change.kind) {
      case "add-member":
        await provisioning.addMember(connection.orgId, change.userId, managedBy, audit);
        break;
      case "end-member":
        await provisioning.endMember(connection.orgId, change.userId, managedBy, audit);
        break;
      case "sync-team": {
        const { teamId } = await provisioning.upsertTeam(
          connection.orgId,
          managedBy,
          { teamId: change.teamId, name: change.name, memberIds: change.memberIds },
          audit,
        );
        if (teamId !== change.teamId) {
          await db()
            .delete(teamScimLinks)
            .where(
              and(eq(teamScimLinks.scimTokenId, connection.id), eq(teamScimLinks.scimGroupId, change.scimGroupId)),
            );
          await db()
            .insert(teamScimLinks)
            .values({ teamId, orgId: connection.orgId, scimTokenId: connection.id, scimGroupId: change.scimGroupId });
        }
        break;
      }
      case "remove-team":
        await provisioning.removeTeam(connection.orgId, managedBy, change.teamId, audit);
        await db().delete(teamScimLinks).where(eq(teamScimLinks.teamId, change.teamId));
        break;
    }
  }
}

/** Every change an org's unrevoked connections need: the repair `scim reconcile` runs. */
export async function orgChanges(
  orgId: string,
): Promise<{ connection: ScimConnection; changes: ProjectionChange[] }[]> {
  const tokens = await verifiedRows(
    scimTokens,
    await db()
      .select()
      .from(scimTokens)
      .where(and(eq(scimTokens.orgId, orgId), sql`${scimTokens.revokedAt} is null`))
      .orderBy(scimTokens.createdAt),
  );
  const result: { connection: ScimConnection; changes: ProjectionChange[] }[] = [];
  for (const connection of tokens) {
    const changes: ProjectionChange[] = [];
    const users = await db()
      .select({ id: scimUsers.id })
      .from(scimUsers)
      .where(eq(scimUsers.connectionId, connection.id));
    for (const user of users) changes.push(...(await userChanges(connection, user.id)));
    changes.push(...(await deletedUserChanges(connection)));
    const groups = await db()
      .select({ id: scimGroups.id })
      .from(scimGroups)
      .where(eq(scimGroups.connectionId, connection.id));
    for (const group of groups) changes.push(...(await groupChanges(connection, group.id)));
    changes.push(...(await deletedGroupChanges(connection)));
    result.push({ connection, changes: dedupe(changes) });
  }
  return result;
}

/** The same change found twice, such as a group synced for each person rejoining it, is made once. */
function dedupe(changes: ProjectionChange[]): ProjectionChange[] {
  const seen = new Set<string>();
  return changes.filter((change) => {
    const key =
      change.kind === "sync-team" || change.kind === "remove-team"
        ? `${change.kind}:${change.scimGroupId}`
        : `member:${change.userId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
