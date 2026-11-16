/**
 * Members and teams an org's directory provisioning manages (FR-016 of 003, feature 012 research R6): a member or team
 * is managed when its `managed_by` names a provisioning connection, set through the provisioning API. The console
 * refuses changes to their membership; role assignments still work.
 */
import "server-only";

import { and, eq, inArray, isNotNull } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { orgMembers } from "../../db/schema/identity";
import { teams } from "../../db/schema/teams";

/** The ids among `userIds` whose membership in the org is managed by provisioning. */
export async function managedMembers(db: CorePlatformDatabase, orgId: string, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), inArray(orgMembers.userId, userIds), isNotNull(orgMembers.managedBy)));
  return new Set(rows.map((row) => row.userId));
}

export async function isManagedMember(db: CorePlatformDatabase, orgId: string, userId: string): Promise<boolean> {
  return (await managedMembers(db, orgId, [userId])).has(userId);
}

export async function managedTeams(db: CorePlatformDatabase, teamIds: string[]): Promise<Set<string>> {
  if (teamIds.length === 0) return new Set();
  const rows = await db
    .select({ teamId: teams.id })
    .from(teams)
    .where(and(inArray(teams.id, teamIds), isNotNull(teams.managedBy)));
  return new Set(rows.map((row) => row.teamId));
}

export async function isManagedTeam(db: CorePlatformDatabase, teamId: string): Promise<boolean> {
  return (await managedTeams(db, [teamId])).has(teamId);
}
