/**
 * The daily key check (FR-011, research R7): one email about each service account key that expires within 7 days,
 * to the people allowed platform:apikey:manage for it (org-wide holders, and for an App's service account, that App's
 * holders too), and cleanup of old rate rows. Products schedule it daily, as they do feature 006's checks. It acts as
 * the system, so it takes the keys object rather than an Access.
 */
import "server-only";

import { and, eq, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, serviceAccounts } from "../../db/schema/access";
import { KEY_EXPIRY_WARNING_DAYS } from "../../db/schema/constants";
import { orgs } from "../../db/schema/identity";
import { renderEmail } from "../auth/emails";
import { recordChange } from "../directory/common";
import { recipientsAllowed } from "../shared/recipients";
import { appRef, MANAGE, ORG } from "./common";
import type { CorePlatformKeys } from "./create-keys";
import { keysInternalsOf } from "./internals";
import { cleanKeyRates } from "./rate";

export const RECIPIENT_LIMIT = 50;
/** How long a claimed warning waits for its check to send it, before another check may. */
export const CLAIM_LEASE_MINUTES = 30;
const SYSTEM = { type: "system" as const, label: "key expiry check" };

export async function checkExpiringKeys(
  keys: CorePlatformKeys,
  options: { limit?: number | undefined } = {},
): Promise<{ warned: number; failed: number; cleaned: number }> {
  const internals = keysInternalsOf(keys);
  const { db, environment } = internals;
  const max = Math.min(Math.max(Math.floor(options.limit ?? 500), 1), 5000);
  // Not claimed, or claimed by a check that stopped before sending (CLAIM_LEASE_MINUTES ago).
  const unclaimed = or(
    isNull(apiKeys.expiryWarningClaimedAt),
    lt(apiKeys.expiryWarningClaimedAt, sql`now() - make_interval(mins => ${CLAIM_LEASE_MINUTES})`),
  );
  const due = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.keyPrefix,
      expiresAt: apiKeys.expiresAt,
      orgId: apiKeys.orgId,
      serviceAccountId: serviceAccounts.id,
      serviceAccount: serviceAccounts.name,
      ownerApp: serviceAccounts.appId,
      orgName: orgs.name,
      orgSlug: orgs.slug,
    })
    .from(apiKeys)
    .innerJoin(serviceAccounts, eq(serviceAccounts.id, apiKeys.serviceAccountId))
    .innerJoin(orgs, eq(orgs.id, apiKeys.orgId))
    .where(
      and(
        isNull(apiKeys.revokedAt),
        // A rotated key's end is expected: its replacement is already in use.
        isNull(apiKeys.replacedById),
        isNull(apiKeys.expiryWarnedAt),
        unclaimed,
        isNotNull(apiKeys.expiresAt),
        gt(apiKeys.expiresAt, sql`now()`),
        lte(apiKeys.expiresAt, sql`now() + make_interval(days => ${KEY_EXPIRY_WARNING_DAYS})`),
        isNull(serviceAccounts.removedAt),
        isNull(orgs.removedAt),
      ),
    )
    .orderBy(apiKeys.expiresAt)
    .limit(max);

  let warned = 0;
  let failed = 0;
  for (const key of due) {
    // Claimed first, so two checks at once send one email (feature 006's conditional update). It's marked sent with
    // its audit record, after sending; a check that stops in between leaves a claim another takes after the lease.
    const claimed = await db
      .update(apiKeys)
      .set({ expiryWarningClaimedAt: sql`now()` as unknown as Date })
      .where(and(eq(apiKeys.id, key.id), isNull(apiKeys.expiryWarnedAt), unclaimed))
      .returning({ id: apiKeys.id });
    if (claimed.length === 0) continue;
    const recipients = await recipientsAllowed({ db, authz: internals.authz }, key.orgId, {
      action: MANAGE,
      resource: key.ownerApp ? appRef(key.ownerApp) : ORG,
      appId: key.ownerApp,
      label: "key expiry check",
      purpose: "API key expiry email recipients",
      limit: RECIPIENT_LIMIT,
    });
    // "{org}" in the path is the org's slug, for consoles whose addresses start with the org (feature 007).
    const path = internals.screenPath.replaceAll("{org}", encodeURIComponent(key.orgSlug));
    const url = new URL(path, environment.baseURL).toString();
    const day = key.expiresAt?.toISOString().slice(0, 10) ?? "";
    let failures = 0;
    for (const recipient of recipients) {
      const message = renderEmail(environment.brand, {
        to: recipient.email,
        subject: `API key ${key.name} for ${key.serviceAccount} expires on ${day}`,
        intro: `The API key ${key.name} (${key.prefix}) of the service account ${key.serviceAccount} in ${key.orgName} expires on ${day} (UTC). Whatever uses it will stop working then.`,
        action: { label: "Rotate the key", url },
        outro:
          "Rotate it with an overlap, then give the new key to whatever uses the old one. This is the only email about this key.",
      });
      try {
        await environment.mailer.send(message);
      } catch {
        failures++;
      }
    }
    const details = {
      serviceAccountId: key.serviceAccountId,
      serviceAccount: key.serviceAccount,
      name: key.name,
      prefix: key.prefix,
      expiresAt: key.expiresAt?.toISOString() ?? null,
      recipients: recipients.length,
    };
    await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      await t
        .update(apiKeys)
        .set({ expiryWarnedAt: sql`now()` as unknown as Date })
        .where(eq(apiKeys.id, key.id));
      await recordChange(t, {
        action: "platform:auth:api-key-expiry-warned",
        orgId: key.orgId,
        appId: key.ownerApp,
        actor: SYSTEM,
        resourceType: "ApiKey",
        resourceId: key.id,
        details,
      });
    });
    if (failures > 0) {
      failed++;
      await recordChange(db, {
        action: "platform:auth:api-key-email-failed",
        orgId: key.orgId,
        appId: key.ownerApp,
        actor: SYSTEM,
        resourceType: "ApiKey",
        resourceId: key.id,
        details: { ...details, failed: failures },
      });
    }
    warned++;
  }
  const cleaned = await cleanKeyRates(db);
  return { warned, failed, cleaned };
}
