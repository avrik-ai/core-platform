/**
 * What the console publishes for backends: a manifest signed with the publishing key, and each org's bundle encrypted
 * under the bundle read key and signed, rebuilt only when it changes.
 */
import { describe, expect, it } from "vitest";

import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { backendSecrets } from "../../../src/server/trust/backends.ts";
import { publishingKeys } from "../../../src/server/trust/keys.ts";
import { publishForBackends } from "../../../src/server/trust/publish.ts";
import { forgetVerifiedStates } from "../../../src/server/trust/state.ts";
import {
  bundleDigest,
  bundleMessage,
  decryptBundle,
  keysMessage,
  type ManifestBody,
  manifestMessage,
  verifyMessage,
} from "../../../src/server/trust/wire.ts";
import { builtInRole, createTestAuthz, internals, worlds } from "../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

describe("publishing for backends", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  async function setup() {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const keys = await testTrust.keys();
    const db = database().db as unknown as CorePlatformDatabase;
    return { db, keys, definition: internals(authz).definition };
  }

  async function published() {
    const [manifest] = await database().query<{ key_version: number; body: string; signature: string }>(
      "select key_version, body, signature from core_platform.published_manifest",
    );
    const bundles = await database().query<{
      org_id: string;
      version: string;
      key_version: number;
      nonce: string;
      payload: string;
      signature: string;
    }>("select * from core_platform.published_bundles");
    const [keySet] = await database().query<{ version: string; key_version: number; jwks: string; signature: string }>(
      "select * from core_platform.published_keys",
    );
    return { manifest, bundles, keySet };
  }

  it("signs a manifest naming every org's bundle, which decrypts with the bundle read key", async () => {
    const { db, keys, definition } = await setup();
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const result = await publishForBackends(db, definition, keys, { now: new Date() });
    expect(result).toMatchObject({ skipped: false, manifest: true });

    const { publicKey } = publishingKeys(keys.current);
    const { manifest, bundles, keySet } = await published();
    expect(
      verifyMessage(
        publicKey,
        manifestMessage(manifest?.key_version ?? 0, manifest?.body ?? ""),
        manifest?.signature ?? "",
      ),
    ).toBe(true);
    const body = JSON.parse(manifest?.body ?? "{}") as ManifestBody;
    expect(body.expires - body.issued).toBe(300_000);
    const entry = body.orgs[org.id as string];
    expect(entry).toEqual({
      v: expect.any(Number),
      locked: false,
      s: bundleDigest(bundles.find((row) => row.org_id === org.id)?.signature ?? ""),
    });

    const bundle = bundles.find((row) => row.org_id === org.id);
    expect(bundle && Number(bundle.version)).toBe(entry?.v);
    const row = bundle as NonNullable<typeof bundle>;
    expect(
      verifyMessage(
        publicKey,
        bundleMessage(row.org_id, Number(row.version), row.key_version, row.nonce, row.payload),
        row.signature,
      ),
    ).toBe(true);
    const bundleKey = Buffer.from(backendSecrets(keys).bundleKeys.split(".")[2] ?? "", "base64url");
    const text = decryptBundle(bundleKey, row.org_id, Number(row.version), row.nonce, row.payload);
    const decrypted = JSON.parse(text ?? "{}") as { org: string; assignments: unknown[] };
    expect(decrypted.org).toBe(org.id);
    expect(decrypted.assignments.length).toBeGreaterThan(0);
    // Bound to its org and version: it doesn't decrypt as another's.
    expect(decryptBundle(bundleKey, row.org_id, Number(row.version) + 1, row.nonce, row.payload)).toBeNull();

    expect(
      verifyMessage(
        publicKey,
        keysMessage(Number(keySet?.version), keySet?.key_version ?? 0, keySet?.jwks ?? ""),
        keySet?.signature ?? "",
      ),
    ).toBe(true);
  });

  it("rebuilds only what changed, and moves the version when the bundle does", async () => {
    const { db, keys, definition } = await setup();
    const { org, user } = await world();
    await publishForBackends(db, definition, keys);
    const before = (await published()).bundles.find((row) => row.org_id === org.id);
    const again = await publishForBackends(db, definition, keys);
    expect(again).toMatchObject({ bundles: 0 });
    expect((await published()).bundles.find((row) => row.org_id === org.id)?.version).toBe(before?.version);

    await assign({ org: org.id, role: builtInRole("demo:editor"), user: user.id });
    const changed = await publishForBackends(db, definition, keys);
    expect(changed).toMatchObject({ manifest: true });
    const after = (await published()).bundles.find((row) => row.org_id === org.id);
    expect(Number(after?.version)).toBe(Number(before?.version) + 1);
  });

  it("never reuses a bundle put back from an older copy, and names each bundle by its signature", async () => {
    const { db, keys, definition } = await setup();
    const { org, user } = await world();
    await publishForBackends(db, definition, keys);
    const [old] = await database().query("select * from core_platform.published_bundles where org_id = $1", [org.id]);
    await assign({ org: org.id, role: builtInRole("demo:editor"), user: user.id });
    await publishForBackends(db, definition, keys);
    const [fresh] = await database().query<{ source: string; signature: string; version: string }>(
      "select * from core_platform.published_bundles where org_id = $1",
      [org.id],
    );
    // The older bundle back, with the current row's unsigned columns copied in.
    await database().tamper(
      `update core_platform.published_bundles set version = $2, nonce = $3, payload = $4, signature = $5
        where org_id = $1`,
      [org.id, old?.version, old?.nonce, old?.payload, old?.signature],
    );
    await publishForBackends(db, definition, keys, { now: new Date(Date.now() + 200_000) });
    const { manifest, bundles } = await published();
    const body = JSON.parse(manifest?.body ?? "{}") as ManifestBody;
    const row = bundles.find((candidate) => candidate.org_id === org.id);
    expect(row?.signature).not.toBe(old?.signature);
    expect(body.orgs[org.id as string]?.s).toBe(bundleDigest(row?.signature ?? ""));
    expect(Number(row?.version)).toBeGreaterThan(Number(fresh?.version));
  });

  it("doesn't take its next manifest's time from a manifest it didn't sign", async () => {
    const { db, keys, definition } = await setup();
    await world();
    await publishForBackends(db, definition, keys);
    const future = Date.now() + 30 * 86_400_000;
    await database().tamper(
      `update core_platform.published_manifest set body = jsonb_set(body::jsonb, '{issued}', to_jsonb($1::bigint))::text`,
      [future],
    );
    await publishForBackends(db, definition, keys, { force: true });
    const body = JSON.parse((await published()).manifest?.body ?? "{}") as ManifestBody;
    expect(body.issued).toBeLessThan(future);
  });

  it("marks a tampered org locked, so backends deny it at once", async () => {
    const { db, keys, definition } = await setup();
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await publishForBackends(db, definition, keys);
    // Removing a sealed record leaves the org's statement naming records that aren't there.
    await database().tamper("delete from core_platform.role_assignments where org_id = $1", [org.id], {
      triggersOff: true,
    });
    forgetVerifiedStates(db);
    await publishForBackends(db, definition, keys, { force: true });
    const body = JSON.parse((await published()).manifest?.body ?? "{}") as ManifestBody;
    expect(body.orgs[org.id as string]?.locked).toBe(true);
  });
});
