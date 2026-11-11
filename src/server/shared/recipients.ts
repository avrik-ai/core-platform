/**
 * The people an email should go to: active members allowed an action, decided by Cedar so custom roles count and
 * denies apply, and recorded as one batch decision (constitution Principle III). Feature 006's cloud account emails
 * and feature 008's key expiry warnings use it (feature 008, research R7).
 */
import "server-only";

import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments } from "../../db/schema/access";
import { orgMembers, users } from "../../db/schema/identity";
import { teamMembers } from "../../db/schema/teams";
import { decideOne, ensureReady, snapshotFor } from "../authz/access";
import { BATCH_LIMIT, recordDecisions } from "../authz/audit";
import type { ResourceRef } from "../authz/declarations";
import type { AuthzInternals } from "../authz/internals";

export type Recipient = { id: string; email: string; name: string };

export type RecipientQuery = {
  action: string;
  resource: ResourceRef;
  /** Also consider people whose roles are for this App, not only those with whole-org roles. */
  appId?: string | null | undefined;
  /** Who the batch decision names as the system actor, such as "cloud account emails". */
  label: string;
  purpose: string;
  limit: number;
};

export async function recipientsAllowed(
  deps: { db: CorePlatformDatabase; authz: AuthzInternals },
  orgId: string,
  query: RecipientQuery,
): Promise<Recipient[]> {
  const { db } = deps;
  const where = (appColumn: typeof roleAssignments.appId): SQL =>
    (query.appId ? or(isNull(appColumn), eq(appColumn, query.appId)) : isNull(appColumn)) as SQL;
  const direct = db
    .select({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .where(
      and(eq(roleAssignments.orgId, orgId), where(roleAssignments.appId), eq(roleAssignments.principalType, "user")),
    );
  const viaTeams = db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(
      roleAssignments,
      and(
        eq(roleAssignments.teamId, teamMembers.teamId),
        eq(roleAssignments.orgId, orgId),
        where(roleAssignments.appId),
      ),
    )
    .where(eq(teamMembers.orgId, orgId));
  const candidates = await db
    .selectDistinct({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .innerJoin(orgMembers, and(eq(orgMembers.userId, users.id), eq(orgMembers.orgId, orgId)))
    .where(
      and(
        eq(orgMembers.status, "active"),
        isNull(users.removedAt),
        or(inArray(users.id, direct), inArray(users.id, viaTeams)),
      ),
    )
    .orderBy(users.email)
    .limit(BATCH_LIMIT);
  if (candidates.length === 0) return [];
  await ensureReady(deps.authz);
  const snapshot = await snapshotFor(deps.authz, orgId);
  const decisions = [];
  for (const candidate of candidates) {
    const result = await decideOne(
      deps.authz,
      {
        identity: {
          principal: { type: "user", userId: candidate.id, email: candidate.email, name: candidate.name },
          orgId,
          appId: null,
          via: "session",
        },
        scope: {},
        action: query.action,
        resource: query.resource,
      },
      snapshot,
    );
    decisions.push({ candidate, result });
  }
  await recordDecisions(db, [
    {
      orgId,
      appId: query.appId ?? null,
      actor: { type: "system", label: query.label },
      source: "console",
      action: query.action,
      resourceType: null,
      resourceId: null,
      allowed: decisions.some((d) => d.result.allowed),
      policies: decisions.flatMap((d) => d.result.policies),
      items: decisions.map(({ candidate, result }) => ({
        action: query.action,
        resourceType: "platform::User",
        resourceId: candidate.id,
        allowed: result.allowed,
        policies: result.policies,
      })),
      details: {
        purpose: query.purpose,
        candidates: decisions.length,
        allowed: decisions.filter((d) => d.result.allowed).length,
      },
    },
  ]);
  return decisions
    .filter((d) => d.result.allowed)
    .map((d) => d.candidate)
    .slice(0, query.limit);
}
