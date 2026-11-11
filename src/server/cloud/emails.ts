/**
 * Failure and recovery emails (FR-011, research R14): once when an account starts failing and once when it recovers,
 * at most one of each a day, to the active members who may manage cloud accounts for the whole org. Cedar decides who
 * those are, so custom roles count and denies apply; the lookup is recorded as one batch decision.
 */
import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { roleAssignments } from "../../db/schema/access";
import { cloudAccounts } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teamMembers } from "../../db/schema/teams";
import { renderEmail } from "../auth/emails";
import { decideOne, ensureReady, snapshotFor } from "../authz/access";
import { BATCH_LIMIT, recordDecisions } from "../authz/audit";
import { recordChange } from "../directory/common";
import type { CloudAccountRow } from "./common";
import type { CloudInternals } from "./internals";

const MANAGE = "platform:cloudaccount:manage";
export const RECIPIENT_LIMIT = 50;
const DAY_MS = 86_400_000;

/** Active members who may manage cloud accounts for the whole org, at most 50 (research R14). */
export async function cloudAdminRecipients(
  internals: CloudInternals,
  orgId: string,
): Promise<{ id: string; email: string; name: string }[]> {
  const db = internals.db;
  const direct = db
    .select({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .where(
      and(eq(roleAssignments.orgId, orgId), isNull(roleAssignments.appId), eq(roleAssignments.principalType, "user")),
    );
  const viaTeams = db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(
      roleAssignments,
      and(
        eq(roleAssignments.teamId, teamMembers.teamId),
        eq(roleAssignments.orgId, orgId),
        isNull(roleAssignments.appId),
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
  await ensureReady(internals.authz);
  const snapshot = await snapshotFor(internals.authz, orgId);
  const decisions = [];
  for (const candidate of candidates) {
    const result = await decideOne(
      internals.authz,
      {
        identity: {
          principal: { type: "user", userId: candidate.id, email: candidate.email, name: candidate.name },
          orgId,
          appId: null,
          via: "session",
        },
        scope: {},
        action: MANAGE,
        resource: { type: "platform::Org" },
      },
      snapshot,
    );
    decisions.push({ candidate, result });
  }
  // One batch record, as feature 004 records batches (constitution Principle III).
  await recordDecisions(db, [
    {
      orgId,
      appId: null,
      actor: { type: "system", label: "cloud account emails" },
      source: "console",
      action: MANAGE,
      resourceType: null,
      resourceId: null,
      allowed: decisions.some((d) => d.result.allowed),
      policies: decisions.flatMap((d) => d.result.policies),
      items: decisions.map(({ candidate, result }) => ({
        action: MANAGE,
        resourceType: "platform::User",
        resourceId: candidate.id,
        allowed: result.allowed,
        policies: result.policies,
      })),
      details: {
        purpose: "cloud account failure and recovery email recipients",
        candidates: decisions.length,
        allowed: decisions.filter((d) => d.result.allowed).length,
      },
    },
  ]);
  return decisions
    .filter((d) => d.result.allowed)
    .map((d) => d.candidate)
    .slice(0, RECIPIENT_LIMIT);
}

/**
 * Sends the failure or recovery email for an account, unless one of the same kind went out in the last day. Claims
 * the day first, so two checks at once send one email. A failed send is audited and doesn't undo the status change.
 */
export async function sendStatusEmail(
  internals: CloudInternals,
  account: CloudAccountRow,
  kind: "failure" | "recovery",
): Promise<void> {
  const column = kind === "failure" ? cloudAccounts.failureEmailedAt : cloudAccounts.recoveryEmailedAt;
  const claimed = await internals.db
    .update(cloudAccounts)
    .set(kind === "failure" ? { failureEmailedAt: new Date() } : { recoveryEmailedAt: new Date() })
    .where(
      and(
        eq(cloudAccounts.id, account.id),
        or(isNull(column), sql`${column} < ${new Date(Date.now() - DAY_MS).toISOString()}::timestamptz`),
      ),
    )
    .returning({ id: cloudAccounts.id });
  if (claimed.length === 0) return;
  const [org] = await internals.db
    .select({ name: orgs.name, slug: orgs.slug })
    .from(orgs)
    .where(eq(orgs.id, account.orgId));
  const recipients = await cloudAdminRecipients(internals, account.orgId);
  // "{org}" in the path is the org's slug, for consoles whose addresses start with the org (feature 007).
  const path = internals.accountsPath.replaceAll("{org}", encodeURIComponent(org?.slug ?? ""));
  const url = new URL(path, internals.environment.baseURL).toString();
  let failed = 0;
  for (const recipient of recipients) {
    const message =
      kind === "failure"
        ? renderEmail(internals.environment.brand, {
            to: recipient.email,
            subject: `Cloud account ${account.name} stopped working`,
            intro: `The cloud account ${account.name} (${account.externalId}) in ${org?.name ?? "your org"} can't be reached any more: ${account.statusReason ?? "AWS refused access to its role."} Products that use it can't work with it until it's fixed.`,
            action: { label: "Review the account", url },
            outro: "Fix the role in AWS, then test the account again. You'll get one more email when it works again.",
          })
        : renderEmail(internals.environment.brand, {
            to: recipient.email,
            subject: `Cloud account ${account.name} works again`,
            intro: `The cloud account ${account.name} (${account.externalId}) in ${org?.name ?? "your org"} can be reached again, and products can use it.`,
            action: { label: "Review the account", url },
            outro: "No action is needed.",
          });
    try {
      await internals.environment.mailer.send(message);
    } catch {
      failed++;
    }
  }
  if (failed > 0) {
    await recordChange(internals.db, {
      action: "cloudaccount.email_failed",
      orgId: account.orgId,
      actor: { type: "system", label: "cloud account emails" },
      resourceType: "platform::CloudAccount",
      resourceId: account.id,
      details: { kind, recipients: recipients.length, failed },
    });
  }
}
