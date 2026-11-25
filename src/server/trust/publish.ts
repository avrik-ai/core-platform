/**
 * What the console publishes for Go and Python backends (docs/authz.md, "Backends and the database"): each org's
 * bundle, encrypted and signed; the token verification keys, signed; and a signed manifest of every org's bundle
 * version and lock, which expires, so a backend never acts on an old or replaced copy.
 *
 * A pass rebuilds only the orgs whose records changed, writes the bundles and the manifest that names them in one
 * transaction, and re-signs the manifest at least every third of its lifetime. One console instance does each pass,
 * under an advisory lock; the others skip it.
 */
import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { authzVersions } from "../../db/schema/authz";
import { orgs } from "../../db/schema/identity";
import { backendIdentities, publishedBundles, publishedKeys, publishedManifest } from "../../db/schema/trust";
import { publishedKeySet } from "../auth/tokens";
import type { AuthzDefinition } from "../authz/schema";
import { bundleActions, bundleEvents, bundleResourceTypes, indexBundle, loadBundle } from "../authz/snapshot";
import { recordTamper } from "./alerts";
import { plainDatabase } from "./database";
import { publishingKeys } from "./keys";
import type { KeyCache } from "./seal";
import { loadVerifiedState } from "./state";
import { verifiedRows } from "./verify";
import {
  bundleDigest,
  bundleMessage,
  decryptBundle,
  encryptBundle,
  keysMessage,
  type ManifestBody,
  manifestMessage,
  signMessage,
  verifyMessage,
} from "./wire";
import { createHash } from "node:crypto";

/** How long a manifest is good for, by default: five minutes. */
export const DEFAULT_PUBLISH_EXPIRY_SECONDS = 300;

export type PublishOptions = {
  /** How long a manifest is good for. Backends deny once it has passed with no newer one. */
  expirySeconds?: number;
  /** Rebuild every org and re-sign everything, as `trust upgrade` does. */
  force?: boolean;
  now?: Date;
};

export type PublishResult = { skipped: true } | { skipped: false; bundles: number; keys: boolean; manifest: boolean };

const LOCK = sql`select pg_try_advisory_xact_lock(hashtext('core_platform.publish')) as locked`;

function fingerprintOf(definition: AuthzDefinition): string {
  const text = JSON.stringify([bundleActions(definition), bundleResourceTypes(definition), bundleEvents(definition)]);
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** The last manifest time this process signed, per database. */
const lastIssued = new WeakMap<object, number>();

function storedBundleVerifies(keys: KeyCache, row: typeof publishedBundles.$inferSelect): boolean {
  const key = keys.version(row.keyVersion);
  if (!key) return false;
  return verifyMessage(
    publishingKeys(key).publicKey,
    bundleMessage(row.orgId, row.version, row.keyVersion, row.nonce, row.payload),
    row.signature,
  );
}

/** The manifest the platform signed last, or null when the stored one isn't that, or claims a time still to come. */
function previousManifest(
  db: CorePlatformDatabase,
  keys: KeyCache,
  row: typeof publishedManifest.$inferSelect | undefined,
  now: Date,
): ManifestBody | null {
  if (!row) return null;
  const key = keys.version(row.keyVersion);
  if (!key || !verifyMessage(publishingKeys(key).publicKey, manifestMessage(row.keyVersion, row.body), row.signature)) {
    recordTamper(db, { check: "manifest", table: "published_manifest", stateKey: "install" });
    return null;
  }
  const body = JSON.parse(row.body) as ManifestBody;
  return body.issued > now.getTime() + 60_000 ? null : body;
}

/** One pass: rebuild what changed, and sign a manifest naming it. */
export async function publishForBackends(
  db: CorePlatformDatabase,
  definition: AuthzDefinition,
  keys: KeyCache,
  options: PublishOptions = {},
): Promise<PublishResult> {
  const now = options.now ?? new Date();
  const expiry = (options.expirySeconds ?? DEFAULT_PUBLISH_EXPIRY_SECONDS) * 1000;
  const keyVersion = keys.current.version;
  const readKey = keys.purpose("bundle-read") as Buffer;
  const { privateKey } = publishingKeys(keys.current);
  const fingerprint = fingerprintOf(definition);

  // Reads happen outside the writing transaction, through the console's own database, so verified states are cached.
  const versions = new Map(
    (await db.select().from(authzVersions)).map((row) => [row.key, `${row.version}.${row.seq}`] as const),
  );
  const live = (await db.select({ id: orgs.id }).from(orgs).where(isNull(orgs.removedAt))).map((row) => row.id);
  const current = new Map((await db.select().from(publishedBundles)).map((row) => [row.orgId, row] as const));

  const [manifestRow] = await db.select().from(publishedManifest);
  const previous = previousManifest(db, keys, manifestRow, now);

  const builtins = versions.get("builtins") ?? "0.0";
  const install = versions.get("install") ?? "0.0";
  const writes: (typeof publishedBundles.$inferInsert)[] = [];
  let changedBundles = 0;
  const locks = new Map<string, boolean>();
  for (const orgId of live) {
    const source = [versions.get(`org:${orgId}`) ?? "0.0", builtins, install, fingerprint, keyVersion].join("/");
    const existing = current.get(orgId);
    const due = existing?.refreshAt != null && existing.refreshAt.getTime() <= now.getTime();
    // A stored bundle is reused only when it's the one the platform signed: one put back from an older copy, or
    // with its unsigned columns changed, is rebuilt.
    // It must also be the one the last manifest named: an older bundle the platform did sign doesn't do.
    const named = previous?.orgs[orgId]?.s;
    const genuine =
      existing !== undefined &&
      storedBundleVerifies(keys, existing) &&
      (named === undefined || named === bundleDigest(existing.signature));
    if (existing && genuine && existing.source === source && !due && !options.force) continue;
    const [orgVersion, orgSeq] = (versions.get(`org:${orgId}`) ?? "0.0").split(".");
    const [builtinVersion, builtinSeq] = builtins.split(".");
    const bundle = await loadBundle(
      db,
      definition,
      orgId,
      {
        org: Number(orgVersion),
        builtins: Number(builtinVersion),
        key: `${orgVersion}.${builtinVersion}`,
        stamp: `${orgVersion}.${builtinVersion}.${orgSeq}.${builtinSeq}`,
      },
      undefined,
      { keys, now },
    );
    locks.set(orgId, bundle.locked === true);
    const text = JSON.stringify(bundle);
    const refreshAt = indexBundle(bundle).refreshAt;
    const before =
      existing &&
      genuine &&
      existing.keyVersion === keyVersion &&
      decryptBundle(readKey, orgId, existing.version, existing.nonce, existing.payload);
    if (existing && before === text) {
      // Unchanged: remember what it was built from, so it isn't rebuilt next time.
      writes.push({ ...existing, source, refreshAt: refreshAt === null ? null : new Date(refreshAt) });
      continue;
    }
    const version = Math.max(existing?.version ?? 0, previous?.orgs[orgId]?.v ?? 0) + 1;
    changedBundles++;
    const { nonce, payload } = encryptBundle(readKey, orgId, version, text);
    writes.push({
      orgId,
      version,
      keyVersion,
      nonce,
      payload,
      signature: signMessage(privateKey, bundleMessage(orgId, version, keyVersion, nonce, payload)),
      source,
      refreshAt: refreshAt === null ? null : new Date(refreshAt),
      publishedAt: now,
    });
  }

  // The token keys, from the signing keys whose seals verify.
  const jwks = JSON.stringify(await publishedKeySet({ db } as never));
  const [keyRow] = await db.select().from(publishedKeys);
  const keysChanged = !keyRow || keyRow.jwks !== jwks || keyRow.keyVersion !== keyVersion || options.force === true;
  const keySetVersion = keysChanged ? (keyRow?.version ?? 0) + 1 : (keyRow?.version as number);

  // Every org's lock, as the console sees it now: a locked org is denied by backends at once.
  for (const orgId of live) {
    if (locks.has(orgId)) continue;
    const states = await Promise.all([
      loadVerifiedState(db, keys, `org:${orgId}`),
      loadVerifiedState(db, keys, "builtins"),
    ]);
    locks.set(
      orgId,
      states.some((state) => state.locked !== null),
    );
  }
  const backendRows = await db.select().from(backendIdentities).where(isNull(backendIdentities.revokedAt));
  const backends = (await verifiedRows(db, backendIdentities, backendRows)).map((row) => row.id).sort();

  const bundleOf = (orgId: string) => writes.find((write) => write.orgId === orgId) ?? current.get(orgId);
  const orgMap: ManifestBody["orgs"] = {};
  for (const orgId of [...live].sort()) {
    const bundle = bundleOf(orgId);
    if (!bundle) continue;
    orgMap[orgId] = { v: bundle.version, locked: locks.get(orgId) === true, s: bundleDigest(bundle.signature) };
  }
  const sameContent =
    previous !== null &&
    manifestRow?.keyVersion === keyVersion &&
    previous.keys === keySetVersion &&
    JSON.stringify(previous.orgs) === JSON.stringify(orgMap) &&
    JSON.stringify(previous.backends) === JSON.stringify(backends);
  const fresh = previous !== null && now.getTime() - previous.issued < expiry / 3;
  const resign = !(sameContent && fresh) || options.force === true || changedBundles > 0 || keysChanged;
  if (!resign && writes.length === 0) return { skipped: false, bundles: 0, keys: false, manifest: false };

  // A manifest never goes backwards in time, even when this instance's clock is behind the last one's, and never
  // takes a time from the database that's later than now allows.
  const issued = Math.max(now.getTime(), (previous?.issued ?? 0) + 1, (lastIssued.get(db) ?? 0) + 1);
  const body: ManifestBody = { issued, expires: issued + expiry, orgs: orgMap, keys: keySetVersion, backends };
  const bodyText = JSON.stringify(body);

  const plain = plainDatabase(db);
  const done = await plain.transaction(async (tx) => {
    const [lock] = (await tx.execute(LOCK)).rows as { locked: boolean }[];
    if (!lock?.locked) return false;
    for (const write of writes) {
      await tx
        .insert(publishedBundles)
        .values(write)
        .onConflictDoUpdate({ target: publishedBundles.orgId, set: { ...write } });
    }
    if (keysChanged) {
      const row = {
        id: true,
        version: keySetVersion,
        keyVersion,
        jwks,
        signature: signMessage(privateKey, keysMessage(keySetVersion, keyVersion, jwks)),
        publishedAt: now,
      };
      await tx.insert(publishedKeys).values(row).onConflictDoUpdate({ target: publishedKeys.id, set: row });
    }
    if (resign) {
      const row = {
        id: true,
        issuedAt: new Date(issued),
        expiresAt: new Date(body.expires),
        keyVersion,
        body: bodyText,
        signature: signMessage(privateKey, manifestMessage(keyVersion, bodyText)),
      };
      await tx.insert(publishedManifest).values(row).onConflictDoUpdate({ target: publishedManifest.id, set: row });
    }
    // A removed org's bundle goes, so nothing about it stays readable.
    await tx.execute(
      sql`delete from core_platform.published_bundles b using core_platform.orgs o
           where o.id = b.org_id and o.removed_at is not null`,
    );
    return true;
  });
  if (!done) return { skipped: true };
  if (resign) lastIssued.set(db, issued);
  return { skipped: false, bundles: changedBundles, keys: keysChanged, manifest: resign };
}

/** For `trust status`: when the manifest was last signed, and when it expires. */
export async function manifestState(db: CorePlatformDatabase) {
  const [row] = await db
    .select({ issuedAt: publishedManifest.issuedAt, expiresAt: publishedManifest.expiresAt })
    .from(publishedManifest)
    .where(and(eq(publishedManifest.id, true)));
  return row ?? null;
}
