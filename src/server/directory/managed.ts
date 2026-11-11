/**
 * Members and teams the org's identity provider manages through SCIM (FR-016, research R7). No column marks them:
 * a member is managed when one of the org's unrevoked SCIM connections provisions them, and a team when it's linked to
 * a SCIM group. The console refuses changes to their membership; role assignments still work.
 */
import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { scimTokens, scimUsers, teamScimLinks } from "../../db/schema/scim";

/** The ids among `userIds` that the org's identity provider manages. */
export async function managedMembers(db: CorePlatformDatabase, orgId: string, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ userId: scimUsers.userId })
    .from(scimUsers)
    .innerJoin(scimTokens, sql`${scimTokens.id}::text = ${scimUsers.connectionId}`)
    .where(and(eq(scimTokens.orgId, orgId), isNull(scimTokens.revokedAt), inArray(scimUsers.userId, userIds)));
  return new Set(rows.map((row) => row.userId).filter((id): id is string => id !== null));
}

export async function isManagedMember(db: CorePlatformDatabase, orgId: string, userId: string): Promise<boolean> {
  return (await managedMembers(db, orgId, [userId])).has(userId);
}

export async function managedTeams(db: CorePlatformDatabase, teamIds: string[]): Promise<Set<string>> {
  if (teamIds.length === 0) return new Set();
  const rows = await db
    .select({ teamId: teamScimLinks.teamId })
    .from(teamScimLinks)
    .where(inArray(teamScimLinks.teamId, teamIds));
  return new Set(rows.map((row) => row.teamId));
}

export async function isManagedTeam(db: CorePlatformDatabase, teamId: string): Promise<boolean> {
  return (await managedTeams(db, [teamId])).has(teamId);
}
