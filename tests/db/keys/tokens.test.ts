/**
 * Short-lived tokens after a key stops working (008 task T014, research R5): tokens from keys and personal tokens
 * carry `cid`, the console refuses them as soon as the credential or its service account stops working, and a
 * backend verifying locally, as feature 003's Go verifier does, keeps accepting them until `exp`.
 */
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet, jwtVerify } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken, revokePersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { CLOCK_TOLERANCE_SECONDS } from "../../../src/server/auth/tokens.ts";
import { createKey, revokeKey, rotateKey } from "../../../src/server/keys/keys.ts";
import { removeServiceAccount, setServiceAccountStatus } from "../../../src/server/keys/service-accounts.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestKeys, keysWorlds, makeServiceAccount, type TestKeys } from "./helpers.ts";

describe("short-lived tokens from keys", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  let exchanges = 0;
  async function exchange(credential: string): Promise<string> {
    const response = await setup.directory.auth.apiHandler.POST(
      new Request(`${BASE_URL}/api/core-platform/v1/auth/token`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential}`,
          "content-type": "application/json",
          // Its own source, so Better Auth's per-source limit on the exchange doesn't apply across tests.
          "x-forwarded-for": `10.20.${Math.floor(++exchanges / 250)}.${exchanges % 250}`,
        },
        body: "{}",
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  }

  const bearer = (value: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${value}` } });
  const consoleAccepts = async (token: string) =>
    (await authenticateRequest(setup.directory.auth, bearer(token))) !== null;

  /** What a backend does: verify against the published keys, with no call back to the platform. */
  async function backendAccepts(token: string): Promise<boolean> {
    const response = await setup.directory.auth.apiHandler.GET(
      new Request(`${BASE_URL}/api/core-platform/v1/auth/jwks`),
    );
    const set = createLocalJWKSet((await response.json()) as JSONWebKeySet);
    try {
      await jwtVerify(token, set, {
        issuer: BASE_URL,
        audience: BASE_URL,
        algorithms: ["EdDSA"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function keyed() {
    const { ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const created = await createKey(ownerAccess, account.id, { name: "Agent", days: 30 });
    return { ownerAccess, account, created, token: await exchange(created.key) };
  }

  it("names the key in cid, and the console's identity carries it", async () => {
    const { created, token } = await keyed();
    expect(decodeJwt(token)).toMatchObject({ cid: created.summary.id, via: "api_key", sub_type: "service_account" });
    expect(await authenticateRequest(setup.directory.auth, bearer(token))).toMatchObject({
      via: "token",
      credentialId: created.summary.id,
      credentialLabel: { name: "Agent", prefix: created.summary.prefix },
    });
    expect(await authenticateRequest(setup.directory.auth, bearer(created.key))).toMatchObject({
      via: "api_key",
      credentialId: created.summary.id,
    });
  });

  it("is refused by the console once the key is revoked, but backends accept it until exp", async () => {
    const { ownerAccess, created, token } = await keyed();
    await revokeKey(ownerAccess, created.summary.id);
    expect(await consoleAccepts(token)).toBe(false);
    expect(await backendAccepts(token)).toBe(true);
  });

  it("is refused once its service account is disabled, and works again when it's enabled", async () => {
    const { ownerAccess, account, token } = await keyed();
    await setServiceAccountStatus(ownerAccess, account.id, { status: "disabled" });
    expect(await consoleAccepts(token)).toBe(false);
    expect(await backendAccepts(token)).toBe(true);
    await setServiceAccountStatus(ownerAccess, account.id, { status: "active" });
    expect(await consoleAccepts(token)).toBe(true);
  });

  it("is refused once its service account is removed", async () => {
    const { ownerAccess, account, token } = await keyed();
    await removeServiceAccount(ownerAccess, account.id, { confirmKeys: 1 });
    expect(await consoleAccepts(token)).toBe(false);
    expect(await backendAccepts(token)).toBe(true);
  });

  it("works through a rotation's overlap and is refused after it ends", async () => {
    const { ownerAccess, created, token } = await keyed();
    await rotateKey(ownerAccess, created.summary.id, { overlap: "1h" });
    expect(await consoleAccepts(token)).toBe(true);
    await database().query("update core_platform.api_keys set expires_at = now() - interval '1 second' where id = $1", [
      created.summary.id,
    ]);
    expect(await consoleAccepts(token)).toBe(false);
    expect(await backendAccepts(token)).toBe(true);
  });

  it("carries cid for personal tokens too, refused once the personal token is revoked", async () => {
    const { org, owner } = await worlds.org();
    const context = { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL };
    const personal = await createPersonalToken(context, {
      userId: String(owner.id),
      orgId: String(org.id),
      name: "CLI",
      expiresAt: new Date(Date.now() + 86_400_000),
      viaSsoSession: false,
    });
    const token = await exchange(personal.token);
    expect(decodeJwt(token)).toMatchObject({ cid: personal.id, via: "personal_token" });
    expect(await authenticateRequest(setup.directory.auth, bearer(token))).toMatchObject({
      credentialId: personal.id,
    });
    await revokePersonalToken(context, { id: personal.id, userId: String(owner.id) });
    expect(await consoleAccepts(token)).toBe(false);
    expect(await backendAccepts(token)).toBe(true);
  });
});
