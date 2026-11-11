/**
 * Failure and recovery emails (FR-011, research R14): once when an account starts failing and once when it recovers,
 * at most one of each a day, to the active members who may manage cloud accounts for the whole org. Cedar decides who
 * those are, so custom roles count and denies apply; the lookup is recorded as one batch decision.
 */
import "server-only";

import { and, eq, isNull, or, sql } from "drizzle-orm";

import { cloudAccounts } from "../../db/schema/apps";
import { orgs } from "../../db/schema/identity";
import { renderEmail } from "../auth/emails";
import { recordChange } from "../directory/common";
import { recipientsAllowed } from "../shared/recipients";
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
  return recipientsAllowed({ db: internals.db, authz: internals.authz }, orgId, {
    action: MANAGE,
    resource: { type: "platform::Org" },
    label: "cloud account emails",
    purpose: "cloud account failure and recovery email recipients",
    limit: RECIPIENT_LIMIT,
  });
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
