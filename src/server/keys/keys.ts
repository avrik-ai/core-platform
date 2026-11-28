/**
 * Service account keys (US1; FR-004 to FR-008, FR-010, FR-013): creating, rotating and revoking. The full key is
 * returned only by createKey and rotateKey; only its prefix and a SHA-256 are stored (research R4).
 */
import "server-only";

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, roleAssignments } from "../../db/schema/access";
import { KEY_OVERLAPS, MAX_KEYS_PER_SERVICE_ACCOUNT, SERVICE_ACCOUNT_KEY_DAYS } from "../../db/schema/constants";
import { CorePlatformAdminError } from "../auth/admin";
import { generateKey } from "../auth/credentials";
import { type Access, ensureReady } from "../authz/access";
import { type AdminActor, actorFor, checkExemptRoles, checkGrants, freshBundle, rulesOfRole } from "../authz/admin";
import { parse, recordChange } from "../directory/common";
import {
  auditActor,
  canSee,
  daysInput,
  dbOf,
  invalid,
  isUniqueViolation,
  isUuid,
  type KeyRow,
  type KeySummary,
  keySummary,
  limit,
  liveApp,
  nameInput,
  notFound,
  orgOfActor,
  type ServiceAccountRow,
  serviceAccountIn,
  sourceOf,
  taken,
  usable,
  type Visibility,
  visibilityOf,
} from "./common";
import { manageableServiceAccount } from "./service-accounts";

const DAY_MS = 86_400_000;

/**
 * Refuses a key for a service account that holds access the admin doesn't (FR-005, research R3): the same rule, Cedar
 * witness checks and wording as assigning those roles. Org Owners, holders of platform:role:grant-any and the operator
 * skip it, as they do when assigning roles.
 */
export async function serviceAccountExceeds(
  actor: AdminActor,
  db: CorePlatformDatabase,
  orgId: string,
  serviceAccountId: string,
): Promise<void> {
  if (actor.kind === "operator") return;
  const held = await db
    .select({ roleId: roleAssignments.roleId, appId: roleAssignments.appId })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.serviceAccountId, serviceAccountId)));
  if (held.length === 0) return;
  await ensureReady(actor.internals);
  const bundle = await freshBundle(actor.internals, db, orgId);
  const grants = [];
  for (const assignment of held) {
    grants.push({ rules: await rulesOfRole(db, assignment.roleId), scope: assignment.appId });
  }
  await checkGrants(actor, db, bundle, grants);
  await checkExemptRoles(
    actor,
    db,
    orgId,
    held.map((assignment) => assignment.roleId),
  );
}

/** The key's own App, or the service account's: an App's service account's keys are always limited to it (FR-001a). */
async function keyApp(
  db: CorePlatformDatabase,
  account: ServiceAccountRow,
  requested: string | null | undefined,
): Promise<{ id: string; name: string } | null> {
  if (account.appId) {
    if (requested && requested !== account.appId) {
      throw invalid("This service account belongs to one App, so its keys are always limited to that App.");
    }
    const app = await liveApp(db, account.orgId, account.appId);
    if (!app) throw notFound();
    return app;
  }
  if (!requested) return null;
  const app = await liveApp(db, account.orgId, requested);
  if (!app) throw invalid("Choose an App from this org.");
  return app;
}

function requireActive(account: ServiceAccountRow) {
  if (account.status !== "active") throw invalid(`${account.name} is disabled. Enable it before changing its keys.`);
}

type NewKey = {
  account: ServiceAccountRow;
  name: string;
  appId: string | null;
  days: number;
  id?: string;
};

/** Inserts a key: created now, expiring `days` from now, recording who created it. */
async function insertKey(db: CorePlatformDatabase, actor: AdminActor, input: NewKey) {
  const { key, prefix, hash } = generateKey();
  const id = input.id ?? newId();
  const now = new Date();
  const creator = auditActor(actor);
  await db.insert(apiKeys).values({
    id,
    orgId: input.account.orgId,
    serviceAccountId: input.account.id,
    appId: input.appId,
    name: input.name,
    keyPrefix: prefix,
    keyHash: hash,
    createdAt: now,
    expiresAt: new Date(now.getTime() + input.days * DAY_MS),
    createdByType: creator.type,
    createdById: creator.type === "system" ? null : creator.id,
    createdByLabel: creator.label?.slice(0, 320) ?? null,
  });
  return { id, key, prefix };
}

const createInput = z.object({
  name: nameInput,
  appId: z.uuid("Choose an App from this org.").nullable().optional(),
  days: daysInput,
});

/** Creates a key (FR-004): shown once, here. At most 10 usable keys per service account (FR-013). */
export async function createKeyAs(
  actor: AdminActor,
  serviceAccountId: string,
  input: z.input<typeof createInput>,
): Promise<{ key: string; summary: KeySummary }> {
  const db = dbOf(actor);
  const { seen } = await manageableServiceAccount(actor, db, serviceAccountId);
  const data = parse(createInput, input);
  try {
    return await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      // Locked, so two creations can't both pass the limit.
      const { orgId, account } = await manageableServiceAccount(actor, t, serviceAccountId, { lock: true, seen });
      requireActive(account);
      const app = await keyApp(t, account, data.appId);
      const [count] = await t
        .select({ count: sql<number>`count(*)::int` })
        .from(apiKeys)
        .where(and(eq(apiKeys.serviceAccountId, account.id), usable()));
      if (Number(count?.count ?? 0) >= MAX_KEYS_PER_SERVICE_ACCOUNT) {
        throw limit(
          `A service account can have at most ${MAX_KEYS_PER_SERVICE_ACCOUNT} keys that haven't expired or been revoked. Revoke one first.`,
        );
      }
      await serviceAccountExceeds(actor, t, orgId, account.id);
      const created = await insertKey(t, actor, {
        account,
        name: data.name,
        appId: app?.id ?? null,
        days: data.days,
      });
      await recordChange(t, {
        action: "platform:auth:api-key-created",
        orgId,
        appId: app?.id ?? null,
        actor: auditActor(actor),
        source: sourceOf(actor),
        resourceType: "ApiKey",
        resourceId: created.id,
        details: {
          serviceAccountId: account.id,
          serviceAccount: account.name,
          name: data.name,
          prefix: created.prefix,
          appId: app?.id ?? null,
          days: data.days,
        },
      });
      return { key: created.key, summary: await keySummary(t, created.id) };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw taken(`This service account already has a key called ${data.name}.`);
    throw error;
  }
}

/**
 * A service account key of a service account the caller may manage, or not found. Authorized before the key is read;
 * pass `seen` from an earlier call to reload it, locked, inside a transaction.
 */
async function manageableKey(
  actor: AdminActor,
  db: CorePlatformDatabase,
  keyId: string,
  options: { serviceAccountId?: string | undefined; lock?: boolean; seen?: Visibility } = {},
): Promise<{ orgId: string; account: ServiceAccountRow; key: KeyRow; seen: Visibility }> {
  const orgId = orgOfActor(actor);
  const seen = options.seen ?? (await visibilityOf(actor, orgId));
  if (!isUuid(keyId)) throw notFound();
  const query = db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.orgId, orgId), isNotNull(apiKeys.serviceAccountId)));
  const [key] = options.lock ? await query.for("update") : await query;
  if (!key?.serviceAccountId) throw notFound();
  if (options.serviceAccountId !== undefined && options.serviceAccountId !== key.serviceAccountId) throw notFound();
  const account = await serviceAccountIn(db, orgId, key.serviceAccountId);
  if (!account || !canSee(seen, account)) throw notFound();
  return { orgId, account, key, seen };
}

/** The offered lifetime closest to the key's own, for its replacement (research R4). */
export function lifetimeOf(key: Pick<KeyRow, "createdAt" | "expiresAt">): number {
  if (!key.expiresAt) return 90;
  const days = (key.expiresAt.getTime() - key.createdAt.getTime()) / DAY_MS;
  return SERVICE_ACCOUNT_KEY_DAYS.reduce((best, offered) =>
    Math.abs(offered - days) < Math.abs(best - days) ? offered : best,
  );
}

const rotateInput = z.object({
  overlap: z.enum(Object.keys(KEY_OVERLAPS) as [keyof typeof KEY_OVERLAPS], {
    error: "Choose an overlap of none, 1h, 1d or 7d.",
  }),
});

/**
 * Rotates a key (FR-007): a new key with the same name, App and lifetime, shown once, while the old one keeps working
 * for the overlap. In one transaction, in research R4's order, so a second rotation of the same key finds it already
 * replaced and is refused.
 */
export async function rotateKeyAs(
  actor: AdminActor,
  keyId: string,
  input: z.input<typeof rotateInput>,
  options: { serviceAccountId?: string | undefined } = {},
): Promise<{ key: string; summary: KeySummary; old: KeySummary }> {
  const db = dbOf(actor);
  const { seen } = await manageableKey(actor, db, keyId, options);
  const { overlap } = parse(rotateInput, input);
  const seconds = KEY_OVERLAPS[overlap];
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const { orgId, account, key } = await manageableKey(actor, t, keyId, { ...options, lock: true, seen });
    requireActive(account);
    refuseUnrotatable(key);
    if (key.appId && !(await liveApp(t, orgId, key.appId))) {
      throw invalid("This key's App was removed, so it can't be rotated. Create a new key.");
    }
    await serviceAccountExceeds(actor, t, orgId, account.id);
    // 1. The new key's id. 2. The old key names it, guarded so a concurrent rotation finds no row.
    const newKeyId = newId();
    const [old] = await t
      .update(apiKeys)
      .set(
        seconds === 0
          ? { replacedById: newKeyId, revokedAt: sql`now()` as unknown as Date }
          : {
              replacedById: newKeyId,
              expiresAt: sql`least(${apiKeys.expiresAt}, now() + make_interval(secs => ${seconds}))` as unknown as Date,
            },
      )
      .where(
        and(
          eq(apiKeys.id, key.id),
          isNull(apiKeys.replacedById),
          isNull(apiKeys.revokedAt),
          sql`(${apiKeys.expiresAt} is null or ${apiKeys.expiresAt} > now())`,
        ),
      )
      .returning();
    if (!old) {
      const [current] = await t.select().from(apiKeys).where(eq(apiKeys.id, key.id));
      refuseUnrotatable(current ?? key);
      throw invalid("This key can't be rotated now. Reload, then try again.");
    }
    // 3. The replacement, with the same name and App. Its foreign key is checked at commit.
    const days = lifetimeOf(key);
    const created = await insertKey(t, actor, { account, name: key.name, appId: key.appId, days, id: newKeyId });
    await recordChange(t, {
      action: "platform:auth:api-key-rotated",
      orgId,
      appId: key.appId,
      actor: auditActor(actor),
      source: sourceOf(actor),
      resourceType: "ApiKey",
      resourceId: key.id,
      details: {
        serviceAccountId: account.id,
        serviceAccount: account.name,
        name: key.name,
        prefix: key.keyPrefix,
        replacedBy: { id: newKeyId, prefix: created.prefix },
        overlap,
        overlapEndsAt: seconds === 0 ? null : (old.expiresAt?.toISOString() ?? null),
        days,
      },
    });
    return { key: created.key, summary: await keySummary(t, newKeyId), old: await keySummary(t, key.id) };
  });
}

/** Refuses rotating a revoked, expired or already rotated key, saying when its overlap ends. */
function refuseUnrotatable(key: KeyRow) {
  if (key.revokedAt) throw invalid("This key is revoked, so it can't be rotated. Create a new key instead.");
  if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) {
    throw invalid("This key has expired, so it can't be rotated. Create a new key instead.");
  }
  if (key.replacedById) {
    const ends = key.expiresAt?.toISOString() ?? "soon";
    throw new CorePlatformAdminError(
      "invalid",
      `This key was already rotated. Its overlap ends at ${ends}; rotate its replacement instead.`,
      { problems: [`This key was already rotated. Its overlap ends at ${ends}.`] },
    );
  }
}

/** Revokes a key (FR-008): refused from the next request. Revoking a key in overlap ends the overlap at once. */
export async function revokeKeyAs(
  actor: AdminActor,
  keyId: string,
  options: { serviceAccountId?: string | undefined } = {},
): Promise<KeySummary> {
  const db = dbOf(actor);
  const { seen } = await manageableKey(actor, db, keyId, options);
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const { orgId, account, key } = await manageableKey(actor, t, keyId, { ...options, lock: true, seen });
    if (key.revokedAt) throw invalid("This key is already revoked.");
    await t
      .update(apiKeys)
      .set({ revokedAt: sql`now()` as unknown as Date })
      .where(eq(apiKeys.id, key.id));
    await recordChange(t, {
      action: "platform:auth:api-key-revoked",
      orgId,
      appId: key.appId,
      actor: auditActor(actor),
      source: sourceOf(actor),
      resourceType: "ApiKey",
      resourceId: key.id,
      details: { serviceAccountId: account.id, serviceAccount: account.name, name: key.name, prefix: key.keyPrefix },
    });
    return keySummary(t, key.id);
  });
}

// The functions screens and products call, with the request's Access (contracts/server.md).

export const createKey = (access: Access, serviceAccountId: string, input: z.input<typeof createInput>) =>
  createKeyAs(actorFor(access), serviceAccountId, input);
export const rotateKey = (access: Access, keyId: string, input: z.input<typeof rotateInput>) =>
  rotateKeyAs(actorFor(access), keyId, input);
export const revokeKey = (access: Access, keyId: string) => revokeKeyAs(actorFor(access), keyId);
