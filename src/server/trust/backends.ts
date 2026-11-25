/**
 * Backend identities (docs/authz.md, "Backends and the database"): each Go or Python backend has its own signing key,
 * which it uses to sign what it reports through the inbox. The console stores only the public half, sealed; the
 * private key is printed once and never stored.
 */
import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { backendIdentities } from "../../db/schema/trust";
import { publishingKeys, rootPublicValue } from "./keys";
import type { KeyCache } from "./seal";
import { verifiedRows } from "./verify";
import { ed25519Private, formatBackendKey, formatBackendPublic, formatBundleKey, rawPublic } from "./wire";
import { randomBytes } from "node:crypto";

export const BACKEND_ADDED = "platform:trust:backend-added";
export const BACKEND_REVOKED = "platform:trust:backend-revoked";

export class BackendIdentityError extends Error {}

/** What every backend needs besides its own key: the bundle read keys and root public values, for each key version. */
export function backendSecrets(keys: KeyCache): { bundleKeys: string; rootPublic: string } {
  const versions = [...keys.keyring].sort((a, b) => b.version - a.version);
  return {
    bundleKeys: versions
      .map((key) => formatBundleKey(key.version, keys.purpose("bundle-read", key.version) as Buffer))
      .join(","),
    rootPublic: versions.map((key) => rootPublicValue(key)).join(","),
  };
}

/** Registers a backend, and returns the environment lines it needs, which are shown once. */
export async function addBackend(
  db: CorePlatformDatabase,
  keys: KeyCache,
  input: { name: string; by: string },
): Promise<{ id: string; name: string; environment: string[] }> {
  const name = input.name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(name)) {
    throw new BackendIdentityError(
      "A backend's name is 1 to 100 letters, digits, spaces, dots, dashes or underscores.",
    );
  }
  const [taken] = await db
    .select({ id: backendIdentities.id })
    .from(backendIdentities)
    .where(and(sql`lower(${backendIdentities.name}) = lower(${name})`, isNull(backendIdentities.revokedAt)));
  if (taken) throw new BackendIdentityError(`A backend named "${name}" already exists. Revoke it first.`);
  const seed = randomBytes(32);
  const publicKey = formatBackendPublic(rawPublic(ed25519Private(seed)));
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(backendIdentities)
      .values({ name, publicKey })
      .returning({ id: backendIdentities.id });
    await tx.insert(auditLog).values({
      kind: "admin_change",
      actorType: "system",
      actorLabel: input.by.slice(0, 320),
      action: BACKEND_ADDED,
      resourceType: "backend",
      resourceId: row?.id ?? null,
      source: "cli",
      details: { name },
    });
    return row?.id as string;
  });
  // The publishing key is derived here only to fail early when the key can't publish.
  publishingKeys(keys.current);
  const secrets = backendSecrets(keys);
  return {
    id,
    name,
    environment: [
      `CORE_PLATFORM_BACKEND_ID=${id}`,
      `CORE_PLATFORM_BACKEND_KEY=${formatBackendKey(seed)}`,
      `CORE_PLATFORM_BUNDLE_KEY=${secrets.bundleKeys}`,
      `CORE_PLATFORM_ROOT_PUBLIC_KEY=${secrets.rootPublic}`,
    ],
  };
}

export type BackendSummary = {
  id: string;
  name: string;
  createdAt: Date;
  revokedAt: Date | null;
  lastBatchAt: Date | null;
  verifies: boolean;
};

export async function listBackends(db: CorePlatformDatabase): Promise<BackendSummary[]> {
  const rows = await db.select().from(backendIdentities).orderBy(backendIdentities.createdAt);
  const kept = new Set((await verifiedRows(db, backendIdentities, rows)).map((row) => row.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    lastBatchAt: row.lastBatchAt,
    verifies: kept.has(row.id),
  }));
}

/** Revokes the active backend with this name: what it reports from then on is refused. */
export async function revokeBackend(db: CorePlatformDatabase, input: { name: string; by: string }): Promise<string> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(backendIdentities)
      .set({ revokedAt: new Date() })
      .where(
        and(sql`lower(${backendIdentities.name}) = lower(${input.name.trim()})`, isNull(backendIdentities.revokedAt)),
      )
      .returning({ id: backendIdentities.id, name: backendIdentities.name });
    if (!row) throw new BackendIdentityError(`No active backend is named "${input.name}".`);
    await tx.insert(auditLog).values({
      kind: "admin_change",
      actorType: "system",
      actorLabel: input.by.slice(0, 320),
      action: BACKEND_REVOKED,
      resourceType: "backend",
      resourceId: row.id,
      source: "cli",
      details: { name: row.name },
    });
    return row.id;
  });
}

/** For tests and `trust backend list`: whether a backend id is registered and active. */
export async function activeBackend(db: CorePlatformDatabase, id: string) {
  const rows = await db
    .select()
    .from(backendIdentities)
    .where(and(eq(backendIdentities.id, id), isNull(backendIdentities.revokedAt)));
  return (await verifiedRows(db, backendIdentities, rows))[0] ?? null;
}
