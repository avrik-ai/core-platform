/**
 * Backend identities (docs/authz.md, "Backends and the database"): each Go or Python backend has its own signing key,
 * which it uses to sign what it reports through the inbox. The console stores only the public half, sealed; the
 * private key is printed once and never stored.
 */
import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { backendIdentities } from "../../db/schema/trust";
import { markAudit } from "../audit/authentic";
import type { KeyServiceResolver } from "./key-services";
import { publishingKeys, rootPublicValue } from "./keys";
import type { KeyCache } from "./seal";
import { verifiedRows } from "./verify";
import {
  ed25519Private,
  formatBackendKey,
  formatBackendPublic,
  formatBundleKey,
  parseBackendKey,
  rawPublic,
} from "./wire";
import { bindings, isWrapped, parseWrapped, unwrapAll, wrapSecret } from "./wrapped";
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

/** A key service to wrap a backend's secrets with, so they're deployed only wrapped. */
export type WrapWith = { provider: string; keyRef: string; resolve?: KeyServiceResolver };

/** A backend's settings: its id, its signing key when known, its bundle keys and the root public values. */
async function backendEnvironment(
  id: string,
  seed: Uint8Array | null,
  keys: KeyCache,
  wrapWith: WrapWith | undefined,
): Promise<string[]> {
  const versions = [...keys.keyring].sort((a, b) => b.version - a.version);
  const wrap = (version: number, binding: string, secret: Uint8Array) =>
    wrapSecret(
      { provider: wrapWith?.provider as string, keyRef: wrapWith?.keyRef as string, version, binding, secret },
      wrapWith?.resolve,
    );
  const bundle: string[] = [];
  for (const key of versions) {
    const secret = keys.purpose("bundle-read", key.version) as Buffer;
    bundle.push(
      wrapWith
        ? await wrap(key.version, bindings.backendBundle(id, key.version), secret)
        : formatBundleKey(key.version, secret),
    );
  }
  const lines = [`CORE_PLATFORM_BACKEND_ID=${id}`];
  if (seed) {
    lines.push(
      `CORE_PLATFORM_BACKEND_KEY=${wrapWith ? await wrap(0, bindings.backendSigning(id), seed) : formatBackendKey(seed)}`,
    );
  }
  lines.push(
    `CORE_PLATFORM_BUNDLE_KEY=${bundle.join(",")}`,
    `CORE_PLATFORM_ROOT_PUBLIC_KEY=${versions.map((key) => rootPublicValue(key)).join(",")}`,
  );
  return lines;
}

/**
 * Registers a backend, and returns the environment lines it needs, which are shown once. With `wrapWith`, its signing
 * key and bundle keys are printed only wrapped by that key service, each bound to this backend.
 */
export async function addBackend(
  db: CorePlatformDatabase,
  keys: KeyCache,
  input: { name: string; by: string; wrapWith?: WrapWith },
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
  // The publishing key is derived here only to fail early when the key can't publish.
  publishingKeys(keys.current);
  // The settings first, wrapped when asked: a key service that refuses leaves nothing registered.
  const id = newId();
  const environment = await backendEnvironment(id, seed, keys, input.wrapWith);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(backendIdentities)
      .values({ id, name, publicKey })
      .returning({ id: backendIdentities.id });
    await tx.insert(auditLog).values(
      await markAudit(tx, {
        kind: "admin_change",
        actorType: "system",
        actorLabel: input.by.slice(0, 320),
        action: BACKEND_ADDED,
        resourceType: "backend",
        resourceId: row?.id ?? null,
        source: "cli",
        details: { name },
      }),
    );
  });
  return { id, name, environment };
}

/**
 * A registered backend's settings again, after a rotation or to move them to or from a key service. The bundle keys
 * and root public values come from the installation key. Its signing key isn't stored, so it's included only when
 * `backendKey` is given (plain or wrapped), after checking it's this backend's.
 */
export async function backendSettings(
  db: CorePlatformDatabase,
  keys: KeyCache,
  input: { name: string; backendKey?: string; wrapWith?: WrapWith; resolve?: KeyServiceResolver },
): Promise<{ id: string; environment: string[] }> {
  const rows = await db
    .select()
    .from(backendIdentities)
    .where(
      and(sql`lower(${backendIdentities.name}) = lower(${input.name.trim()})`, isNull(backendIdentities.revokedAt)),
    );
  const [row] = await verifiedRows(db, backendIdentities, rows);
  if (!row)
    throw new BackendIdentityError(
      `No active backend named "${input.name}" verifies. List them with \`core-platform trust backend list\`.`,
    );
  let seed: Uint8Array | null = null;
  const given = input.backendKey?.trim();
  if (given) {
    if (isWrapped(given)) {
      const value = parseWrapped(given, "The backend key");
      const [unwrapped] = await unwrapAll(
        [{ value, binding: bindings.backendSigning(row.id), label: "The backend key" }],
        input.resolve ? { resolve: input.resolve } : {},
      );
      seed = unwrapped as Uint8Array;
    } else {
      if (!parseBackendKey(given))
        throw new BackendIdentityError("The backend key isn't a cbs1.… key or a wrapped one.");
      seed = new Uint8Array(Buffer.from(given.slice("cbs1.".length), "base64url"));
    }
    if (formatBackendPublic(rawPublic(ed25519Private(Buffer.from(seed)))) !== row.publicKey) {
      throw new BackendIdentityError(`That backend key isn't ${row.name}'s.`);
    }
  }
  return { id: row.id, environment: await backendEnvironment(row.id, seed, keys, input.wrapWith) };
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
    await tx.insert(auditLog).values(
      await markAudit(tx, {
        kind: "admin_change",
        actorType: "system",
        actorLabel: input.by.slice(0, 320),
        action: BACKEND_REVOKED,
        resourceType: "backend",
        resourceId: row.id,
        source: "cli",
        details: { name: row.name },
      }),
    );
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
