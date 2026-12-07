/**
 * `core-platform scim release`: ends SCIM for an org. Every token stops working, and the people and teams SCIM managed
 * become ordinary members and teams that admins can change again. Nobody loses access. It's what an operator runs
 * before or after turning SCIM off (docs/identity-providers.md), when the console no longer shows the tokens.
 */
import "server-only";

import { and, eq, isNull, like } from "drizzle-orm";

import { orgMembers } from "../../../db/schema/identity";
import { scimTokens } from "../../../db/schema/scim";
import { teams } from "../../../db/schema/teams";
import type { ExtensionActor } from "../../extensions/types";
import { EXTENSION_ID } from "../declaration";
import { services } from "../services";
import { revokeScimToken } from "./tokens";

export type ReleaseReport = {
  applied: boolean;
  tokens: { id: string; name: string }[];
  /** How many memberships and teams SCIM manages. */
  members: number;
  teams: number;
};

/** The org's report. Needs connected services (command-services.ts). */
export async function releaseOrg(
  actor: ExtensionActor,
  orgId: string,
  options: { apply: boolean },
): Promise<ReleaseReport> {
  const { db, provisioning } = services();
  const managed = `${EXTENSION_ID}:%`;
  const tokens = await db
    .select({ id: scimTokens.id, name: scimTokens.name })
    .from(scimTokens)
    .where(and(eq(scimTokens.orgId, orgId), isNull(scimTokens.revokedAt)))
    .orderBy(scimTokens.createdAt);
  const members = await db
    .select({ managedBy: orgMembers.managedBy })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), like(orgMembers.managedBy, managed)));
  const managedTeams = await db
    .select({ managedBy: teams.managedBy })
    .from(teams)
    .where(and(eq(teams.orgId, orgId), like(teams.managedBy, managed), isNull(teams.removedAt)));
  if (options.apply) {
    for (const token of tokens) await revokeScimToken(actor, orgId, token.id);
    // Including those of a token revoked earlier whose release didn't finish.
    const connections = new Set([...members, ...managedTeams].map((row) => row.managedBy as string));
    for (const connection of connections) await provisioning.release(orgId, connection);
  }
  return { applied: options.apply, tokens, members: members.length, teams: managedTeams.length };
}
