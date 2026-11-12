/**
 * License notice emails (feature 009, FR-025 to FR-027, research R10): `cp.licensing.sendNotices()`, which products
 * run daily from their scheduler. Each notice is claimed before it's sent, by inserting a `license_notices` row with
 * `ON CONFLICT DO NOTHING RETURNING` on org, module, kind and end date, so repeated runs and several consoles sharing a
 * database send each email once. A failed send deletes its claim, so the next run retries it.
 *
 * A run sends only the latest kind that's due; earlier kinds it missed are claimed without sending, so an org that was
 * offline for a week doesn't get every warning at once. Each stage change from expiring onward is audited once, as a
 * system event for the org, with the time the stage took effect.
 */
import "server-only";

import { and, eq, isNull, lt } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { LICENSE_NOTICE_KINDS } from "../../db/schema/constants";
import { orgs } from "../../db/schema/identity";
import { licenseNotices } from "../../db/schema/license";
import { renderEmail } from "../auth/emails";
import type { AuditActor } from "../authz/audit";
import { recordChange } from "../directory/common";
import type { DirectoryInternals } from "../directory/internals";
import { orgOwners } from "../directory/orgs";
import { orgLicensing } from "./org-licensing";
import { WARNING_DAYS } from "./stage";

type Kind = (typeof LICENSE_NOTICE_KINDS)[number];
const DAY_MS = 86_400_000;
const ACTOR: AuditActor = { type: "system", label: "license notices" };
/** Kinds whose claim marks a stage change (FR-027). */
const STAGES: Partial<Record<Kind, string>> = {
  "expiring-30": "expiring",
  grace: "grace",
  "read-only": "read-only",
  locked: "locked",
};

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

/** The notice kinds due at `now`, in order, each with when it became due. */
export function dueKinds(
  terms: { endsAt: Date; readOnlyAt: Date; lockedAt: Date },
  now: Date,
): { kind: Kind; at: Date }[] {
  const end = terms.endsAt.getTime();
  const all: { kind: Kind; at: Date }[] = [
    { kind: "expiring-30", at: new Date(end - WARNING_DAYS * DAY_MS) },
    { kind: "expiring-7", at: new Date(end - 7 * DAY_MS) },
    { kind: "expiring-1", at: new Date(end - DAY_MS) },
    { kind: "grace", at: terms.endsAt },
    { kind: "read-only", at: terms.readOnlyAt },
    { kind: "locked", at: terms.lockedAt },
  ];
  return all.filter((item) => now.getTime() >= item.at.getTime());
}

function content(
  kind: Kind,
  input: { label: string; org: string; endsAt: Date; readOnlyAt: Date; lockedAt: Date },
): { subject: string; intro: string; outro: string } {
  const { label, org } = input;
  const ends = dateFormat.format(input.endsAt);
  switch (kind) {
    case "expiring-30":
    case "expiring-7":
    case "expiring-1": {
      const left = { "expiring-30": "30 days", "expiring-7": "7 days", "expiring-1": "1 day" }[kind];
      return {
        subject: `${label} for ${org} ends in ${left}`,
        intro: `The ${label} license for ${org} ends on ${ends}.`,
        outro: `After that, ${label} keeps working until ${dateFormat.format(input.readOnlyAt)}, then becomes read-only. Renew the license to keep using it. No data is deleted.`,
      };
    }
    case "grace":
      return {
        subject: `The ${label} license for ${org} has ended`,
        intro: `The ${label} license for ${org} ended on ${ends}. ${label} keeps working until ${dateFormat.format(input.readOnlyAt)}.`,
        outro: "Renew the license to keep using it. No data is deleted.",
      };
    case "read-only":
      return {
        subject: `${label} for ${org} is now read-only`,
        intro: `${label} for ${org} is read-only: people can open and export everything, but can't change anything.`,
        outro: `On ${dateFormat.format(input.lockedAt)} it locks until the license is renewed. No data is deleted.`,
      };
    case "locked":
      return {
        subject: `${label} for ${org} is locked`,
        intro: `${label} for ${org} is locked until the license is renewed.`,
        outro: "All its data is kept. Renewing the license restores it at once.",
      };
  }
}

export async function sendNotices(
  internals: DirectoryInternals,
  input: { now?: Date } = {},
): Promise<{ sent: number; failed: number }> {
  const now = input.now ?? new Date();
  const db = internals.db;
  const paid = [...internals.modules.values()].filter((module) => module.licensed);
  if (paid.length === 0) return { sent: 0, failed: 0 };
  const orgRows = await db
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug })
    .from(orgs)
    .where(isNull(orgs.removedAt));
  let sent = 0;
  let failed = 0;
  for (const org of orgRows) {
    const licensing = await orgLicensing(db, org.id, { now });
    for (const module of paid) {
      const derived = licensing.modules.get(module.id);
      if (!derived?.endsAt || !derived.readOnlyAt || !derived.lockedAt) continue;
      const terms = { endsAt: derived.endsAt, readOnlyAt: derived.readOnlyAt, lockedAt: derived.lockedAt };
      const due = dueKinds(terms, now);
      const latest = due.at(-1);
      if (!latest) continue;
      // Earlier kinds this run skips: claimed unsent, each stage audited once.
      for (const item of due.slice(0, -1)) {
        await db.transaction(async (tx) => {
          const t = tx as unknown as CorePlatformDatabase;
          const claimed = await claim(t, org.id, module.id, item.kind, terms.endsAt, now);
          if (claimed) await recordStage(t, org.id, module.id, item);
        });
      }
      const claimed = await claim(db, org.id, module.id, latest.kind, terms.endsAt, now, { reclaim: true });
      if (!claimed) continue;
      const outcome = await deliver(internals, { org, module, kind: latest.kind, terms });
      // Sent to anyone: the notice stays claimed, so nobody who got it gets it again. Sent to no one: the claim is
      // released, so the next run tries again. Either way a failure is audited.
      const sentToSomeone = outcome.delivered > 0 || outcome.failed === 0;
      if (outcome.failed > 0) failed++;
      if (sentToSomeone) {
        await db.transaction(async (tx) => {
          const t = tx as unknown as CorePlatformDatabase;
          await t.update(licenseNotices).set({ sentAt: new Date() }).where(eq(licenseNotices.id, claimed));
          await recordStage(t, org.id, module.id, latest);
          if (outcome.failed > 0) await noticeFailed(t, org.id, module.id, latest.kind, outcome);
        });
        sent++;
      } else {
        await db.transaction(async (tx) => {
          const t = tx as unknown as CorePlatformDatabase;
          await t.delete(licenseNotices).where(eq(licenseNotices.id, claimed));
          await noticeFailed(t, org.id, module.id, latest.kind, outcome);
        });
      }
    }
  }
  return { sent, failed };
}

async function noticeFailed(
  db: CorePlatformDatabase,
  orgId: string,
  moduleId: string,
  kind: Kind,
  outcome: { delivered: number; failed: number; error: string | null },
) {
  await recordChange(db, {
    action: "license.notice_failed",
    orgId,
    actor: ACTOR,
    resourceType: "platform::License",
    resourceId: moduleId,
    details: {
      module: moduleId,
      kind,
      recipients: outcome.delivered + outcome.failed,
      failed: outcome.failed,
      error: outcome.error,
    },
  });
}

/** How long a claimed notice waits for its run to send it, before another run may. */
export const CLAIM_LEASE_MINUTES = 30;

/**
 * Claims a notice, so two runs at once send it once. With `reclaim`, a claim left unsent for CLAIM_LEASE_MINUTES is
 * taken again, since its run stopped before sending (code review 2026-11-11, P1 #15). Earlier kinds a run skips are
 * claimed without it: they stay unsent on purpose, and a later run never makes them the latest again.
 */
async function claim(
  db: CorePlatformDatabase,
  orgId: string,
  moduleId: string,
  kind: Kind,
  endsAt: Date,
  now: Date,
  options: { reclaim?: boolean } = {},
): Promise<string | null> {
  const rows = await db
    .insert(licenseNotices)
    .values({ orgId, moduleId, kind, endsAt, claimedAt: now })
    .onConflictDoNothing()
    .returning({ id: licenseNotices.id });
  if (rows[0]) return rows[0].id;
  if (!options.reclaim) return null;
  const stale = new Date(now.getTime() - CLAIM_LEASE_MINUTES * 60_000);
  const reclaimed = await db
    .update(licenseNotices)
    .set({ claimedAt: now })
    .where(
      and(
        eq(licenseNotices.orgId, orgId),
        eq(licenseNotices.moduleId, moduleId),
        eq(licenseNotices.kind, kind),
        eq(licenseNotices.endsAt, endsAt),
        isNull(licenseNotices.sentAt),
        lt(licenseNotices.claimedAt, stale),
      ),
    )
    .returning({ id: licenseNotices.id });
  return reclaimed[0]?.id ?? null;
}

async function recordStage(db: CorePlatformDatabase, orgId: string, moduleId: string, item: { kind: Kind; at: Date }) {
  const stage = STAGES[item.kind];
  if (!stage) return;
  await recordChange(db, {
    action: "license.stage_changed",
    orgId,
    actor: ACTOR,
    resourceType: "platform::License",
    resourceId: moduleId,
    details: { module: moduleId, stage, at: item.at.toISOString() },
  });
}

async function deliver(
  internals: DirectoryInternals,
  input: {
    org: { id: string; name: string; slug: string };
    module: { id: string; label: string };
    kind: Kind;
    terms: { endsAt: Date; readOnlyAt: Date; lockedAt: Date };
  },
): Promise<{ delivered: number; failed: number; error: string | null }> {
  const recipients = await orgOwners(internals.db, input.org.id);
  if (recipients.length === 0) return { delivered: 0, failed: 0, error: null };
  const url = new URL(
    `/${encodeURIComponent(input.org.slug)}/admin/general/license`,
    internals.environment.baseURL,
  ).toString();
  const text = content(input.kind, { label: input.module.label, org: input.org.name, ...input.terms });
  let delivered = 0;
  let failed = 0;
  let error: string | null = null;
  for (const recipient of recipients) {
    try {
      await internals.environment.mailer.send(
        renderEmail(internals.environment.brand, {
          to: recipient.email,
          subject: text.subject,
          intro: text.intro,
          action: { label: "Open License and modules", url },
          outro: text.outro,
        }),
      );
      delivered++;
    } catch (cause) {
      failed++;
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }
  return { delivered, failed, error };
}

/** For tests: whether a notice was claimed. */
export async function claimedNotices(db: CorePlatformDatabase, orgId: string) {
  return db
    .select()
    .from(licenseNotices)
    .where(and(eq(licenseNotices.orgId, orgId)));
}
