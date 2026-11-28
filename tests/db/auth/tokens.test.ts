/**
 * US4: service account keys, personal tokens and short-lived tokens (FR-022 to FR-027). Every rejection in FR-034 for
 * credentials has a case here.
 */
import { decodeJwt, decodeProtectedHeader, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it } from "vitest";

import { createPersonalToken, createServiceAccountKey, revokePersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { apiCall } from "../api/call.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth, withClock } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";
const DAY = 24 * 60 * 60 * 1000;

describe("keys, personal tokens and short-lived tokens", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let clock: ReturnType<typeof withClock> | undefined;
  afterEach(() => {
    clock?.restore();
    clock = undefined;
  });

  const admin = (setup: TestAuth) => ({ db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL });
  const bearer = (value: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${value}` } });
  // Through apiCall(), which checks each answer against the route's description (feature 008).
  const exchange = async (setup: TestAuth, credential: string, body: unknown = {}) =>
    (await apiCall(setup.auth, "POST", "/auth/token", { token: credential, json: body })).response;

  async function world(setup: TestAuth) {
    const org = await make.org();
    const app = await make.app(org.id, { enabled_modules: ["insights", "compliance"] });
    const otherApp = await make.app(org.id);
    const serviceAccount = await make.serviceAccount(org.id);
    const user = await make.user({ email_verified: true });
    await make.orgMember(org.id, user.id);
    const { key } = await createServiceAccountKey(admin(setup), {
      serviceAccountId: String(serviceAccount.id),
      appId: String(app.id),
      name: "Ingest",
    });
    const { token: personal, id: personalId } = await createPersonalToken(admin(setup), {
      userId: String(user.id),
      orgId: String(org.id),
      name: "My CLI",
      expiresAt: new Date(Date.now() + 30 * DAY),
      viaSsoSession: false,
    });
    return { org, app, otherApp, serviceAccount, user, key, personal, personalId };
  }

  describe("identity", () => {
    it("a service account key resolves to the service account, its org and its App", async () => {
      const setup = createTestAuth(database());
      const { org, app, serviceAccount, key } = await world(setup);
      expect(await authenticateRequest(setup.auth, bearer(key))).toMatchObject({
        principal: { type: "service_account", serviceAccountId: serviceAccount.id },
        orgId: org.id,
        appId: app.id,
        via: "api_key",
      });
    });

    it("a personal token resolves to the person in the token's org", async () => {
      const setup = createTestAuth(database());
      const { org, user, personal } = await world(setup);
      expect(await authenticateRequest(setup.auth, bearer(personal))).toMatchObject({
        principal: { type: "user", userId: user.id, email: user.email },
        orgId: org.id,
        appId: null,
        via: "personal_token",
      });
    });

    it("using a key records its last use and no other credential's", async () => {
      const setup = createTestAuth(database());
      const { key, personalId } = await world(setup);
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      await database().query("update core_platform.api_keys set last_used_at = $1 where id = $2", [
        hourAgo,
        personalId,
      ]);
      const unused = await make.serviceAccount((await make.org()).id);
      const { id: unusedId } = await createServiceAccountKey(admin(setup), {
        serviceAccountId: String(unused.id),
        name: "Unused",
      });

      expect(await authenticateRequest(setup.auth, bearer(key))).not.toBeNull();

      const lastUsed = async (where: string, value: string) =>
        (
          await database().query<{ last_used_at: Date | null }>(
            `select last_used_at from core_platform.api_keys where ${where} = $1`,
            [value],
          )
        )[0]?.last_used_at;
      expect(await lastUsed("key_prefix", key.split("_").slice(0, 2).join("_"))).not.toBeNull();
      expect(await lastUsed("id", unusedId)).toBeNull();
      expect(await lastUsed("id", personalId)).toEqual(hourAgo);
    });

    it("a missing Authorization header falls back to the session cookie, and a bad one doesn't", async () => {
      const setup = createTestAuth(database());
      expect(await authenticateRequest(setup.auth, new Request(`${BASE_URL}/x`))).toBeNull();
      expect(await authenticateRequest(setup.auth, bearer("not-a-key"))).toBeNull();
    });
  });

  describe("exchange", () => {
    it("gives a 15-minute EdDSA token with the contract's claims for each credential", async () => {
      const setup = createTestAuth(database());
      const { org, app, serviceAccount, user, key, personal } = await world(setup);

      const keyResponse = await exchange(setup, key);
      expect(keyResponse.status).toBe(200);
      const { token, expiresAt } = (await keyResponse.json()) as { token: string; expiresAt: string };
      const claims = decodeJwt(token);
      expect(decodeProtectedHeader(token)).toMatchObject({ alg: "EdDSA" });
      expect(claims).toMatchObject({
        iss: BASE_URL,
        aud: BASE_URL,
        sub: serviceAccount.id,
        sub_type: "service_account",
        org: org.id,
        app: app.id,
        modules: ["insights", "compliance"],
        via: "api_key",
      });
      expect(Number(claims.exp) - Number(claims.iat)).toBe(15 * 60);
      expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/);
      expect(new Date(expiresAt).getTime()).toBe(Number(claims.exp) * 1000);

      const personalClaims = decodeJwt(((await (await exchange(setup, personal)).json()) as { token: string }).token);
      expect(personalClaims).toMatchObject({
        sub: user.id,
        sub_type: "user",
        org: org.id,
        app: null,
        modules: [],
        via: "personal_token",
      });

      // The token itself authenticates, verified locally against the published keys.
      expect(await authenticateRequest(setup.auth, bearer(token))).toMatchObject({
        principal: { type: "service_account", serviceAccountId: serviceAccount.id },
        orgId: org.id,
        appId: app.id,
        via: "token",
      });
    });

    it("gives a signed-in person a token for their current org, limited to an App on request", async () => {
      const setup = createTestAuth(database());
      const { org, app } = await world(setup);
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "exchange@example.com", password: PASSWORD });
      const [user] = await database().query<{ id: string }>(
        "select id from core_platform.users where email = 'exchange@example.com'",
      );
      await make.orgMember(org.id, user?.id);
      await person.get(setup.mail.lastTo("exchange@example.com")?.links[0] ?? "");
      const { response } = await apiCall(setup.auth, "POST", "/auth/token", {
        json: { appId: app.id },
        headers: { cookie: person.headers().get("cookie") ?? "", origin: BASE_URL },
      });
      expect(response.status).toBe(200);
      const claims = decodeJwt(((await response.json()) as { token: string }).token);
      expect(claims).toMatchObject({ sub: user?.id, sub_type: "user", org: org.id, app: app.id, via: "session" });
    });

    it("answers an App outside the credential's org, or another App than the key's, with 404", async () => {
      const setup = createTestAuth(database());
      const { otherApp, key, personal } = await world(setup);
      const foreignOrg = await make.org();
      const foreignApp = await make.app(foreignOrg.id);
      expect((await exchange(setup, personal, { appId: foreignApp.id })).status).toBe(404);
      expect((await exchange(setup, key, { appId: otherApp.id })).status).toBe(404);
      expect((await exchange(setup, personal, { appId: "not-a-uuid" })).status).toBe(404);
    });

    it("publishes only public keys, at the versioned address", async () => {
      const setup = createTestAuth(database());
      const { key } = await world(setup);
      await exchange(setup, key);
      const { response } = await apiCall(setup.auth, "GET", "/auth/jwks");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("max-age");
      const { keys } = (await response.json()) as { keys: Record<string, unknown>[] };
      expect(keys.length).toBeGreaterThan(0);
      for (const published of keys) {
        expect(published).not.toHaveProperty("d");
        expect(published).toMatchObject({ kty: "OKP", crv: "Ed25519" });
      }
    });

    it("doesn't offer Better Auth's own token endpoint, or a token on get-session", async () => {
      const setup = createTestAuth(database());
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "no-plugin-token@example.com", password: PASSWORD });
      await person.get(setup.mail.lastTo("no-plugin-token@example.com")?.links[0] ?? "");
      expect((await person.get("/token")).status).toBe(404);
      const session = await person.get("/get-session");
      expect(session.headers.get("set-auth-jwt")).toBeNull();
    });

    it("writes a token-issued record, and records for creating and revoking a personal token, with no secrets", async () => {
      const setup = createTestAuth(database());
      const { org, user, key, personal, personalId } = await world(setup);
      await exchange(setup, key);
      await revokePersonalToken(admin(setup), { id: personalId, userId: String(user.id) });
      const rows = await database().query<{ action: string; kind: string; details: unknown }>(
        "select action, kind, details from core_platform.audit_log where org_id = $1 order by id",
        [org.id],
      );
      expect(rows.map((row) => row.action)).toEqual([
        "platform:auth:api-key-created",
        "platform:auth:personal-token-created",
        "platform:auth:token-issued",
        "platform:auth:personal-token-revoked",
      ]);
      const text = JSON.stringify(rows);
      expect(text).not.toContain(key);
      expect(text).not.toContain(personal);
    });
  });

  describe("rejections (FR-025, FR-034)", () => {
    it("refuses revoked and expired keys and tokens with 401", async () => {
      const setup = createTestAuth(database());
      const { serviceAccount, user, org, personal, personalId } = await world(setup);
      await revokePersonalToken(admin(setup), { id: personalId, userId: String(user.id) });
      expect(await authenticateRequest(setup.auth, bearer(personal))).toBeNull();
      expect((await exchange(setup, personal)).status).toBe(401);

      const { key: expiring } = await createServiceAccountKey(admin(setup), {
        serviceAccountId: String(serviceAccount.id),
        name: "Short-lived",
        expiresAt: new Date(Date.now() + 60_000),
      });
      const { token: soon } = await createPersonalToken(admin(setup), {
        userId: String(user.id),
        orgId: String(org.id),
        name: "Soon",
        expiresAt: new Date(Date.now() + 120_000),
        viaSsoSession: false,
      });
      clock = withClock();
      clock.advance(10 * 60_000);
      expect(await authenticateRequest(setup.auth, bearer(expiring))).toBeNull();
      expect(await authenticateRequest(setup.auth, bearer(soon))).toBeNull();
    });

    it("refuses the key of a removed or disabled service account", async () => {
      const setup = createTestAuth(database());
      const { serviceAccount, key } = await world(setup);
      await database().query("update core_platform.service_accounts set status = 'disabled' where id = $1", [
        serviceAccount.id,
      ]);
      expect(await authenticateRequest(setup.auth, bearer(key))).toBeNull();
      await database().query(
        "update core_platform.service_accounts set status = 'active', removed_at = now() where id = $1",
        [serviceAccount.id],
      );
      expect(await authenticateRequest(setup.auth, bearer(key))).toBeNull();
    });

    // Backends accept a short-lived token until it expires; the console checks its owner on every request.
    it("refuses a person's short-lived token once they're suspended, leave the org, or the org is removed", async () => {
      const setup = createTestAuth(database());
      const { org } = await world(setup);
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "short-lived@example.com", password: PASSWORD });
      const [user] = await database().query<{ id: string }>(
        "select id from core_platform.users where email = 'short-lived@example.com'",
      );
      await make.orgMember(org.id, user?.id);
      await person.get(setup.mail.lastTo("short-lived@example.com")?.links[0] ?? "");
      const { response } = await apiCall(setup.auth, "POST", "/auth/token", {
        json: {},
        headers: { cookie: person.headers().get("cookie") ?? "", origin: BASE_URL },
      });
      const { token } = (await response.json()) as { token: string };
      const works = async () => (await authenticateRequest(setup.auth, bearer(token))) !== null;
      expect(await works()).toBe(true);

      await database().query("update core_platform.users set status = 'suspended' where id = $1", [user?.id]);
      expect(await works()).toBe(false);
      await database().query("update core_platform.users set status = 'active' where id = $1", [user?.id]);
      expect(await works()).toBe(true);

      await database().query(
        "update core_platform.org_members set status = 'suspended' where org_id = $1 and user_id = $2",
        [org.id, user?.id],
      );
      expect(await works()).toBe(false);
      await database().query(
        "update core_platform.org_members set status = 'active' where org_id = $1 and user_id = $2",
        [org.id, user?.id],
      );
      expect(await works()).toBe(true);

      await database().query("update core_platform.orgs set removed_at = now() where id = $1", [org.id]);
      expect(await works()).toBe(false);
    });

    it("refuses a personal token after its owner leaves the org, or is suspended", async () => {
      const setup = createTestAuth(database());
      const { org, user, personal } = await world(setup);
      await database().query("update core_platform.users set status = 'suspended' where id = $1", [user.id]);
      expect(await authenticateRequest(setup.auth, bearer(personal))).toBeNull();
      await database().query("update core_platform.users set status = 'active' where id = $1", [user.id]);
      expect(await authenticateRequest(setup.auth, bearer(personal))).not.toBeNull();
      await database().query("delete from core_platform.org_members where org_id = $1 and user_id = $2", [
        org.id,
        user.id,
      ]);
      expect(await authenticateRequest(setup.auth, bearer(personal))).toBeNull();
      // Leaving the org deleted the token (FR-022b).
      expect(await database().query("select 1 from core_platform.api_keys where user_id = $1", [user.id])).toEqual([]);
    });

    it("refuses an expired short-lived token, and accepts one within the 60-second clock tolerance", async () => {
      const setup = createTestAuth(database());
      const { key } = await world(setup);
      const { token } = (await (await exchange(setup, key)).json()) as { token: string };
      clock = withClock();
      clock.advance(15 * 60_000 + 30_000);
      expect(await authenticateRequest(setup.auth, bearer(token))).not.toBeNull();
      clock.advance(60_000);
      expect(await authenticateRequest(setup.auth, bearer(token))).toBeNull();
    });

    it("refuses a tampered token, a token from another installation, and another algorithm", async () => {
      const setup = createTestAuth(database());
      const { key } = await world(setup);
      const { token } = (await (await exchange(setup, key)).json()) as { token: string };
      const [header, payload, signature] = token.split(".");
      const changed = Buffer.from(JSON.stringify({ ...decodeJwt(token), org: crypto.randomUUID() })).toString(
        "base64url",
      );
      expect(await authenticateRequest(setup.auth, bearer(`${header}.${changed}.${signature}`))).toBeNull();
      expect(payload).toBeDefined();

      const other = createTestAuth(database(), { baseURL: "http://localhost:3200" });
      const otherWorld = await world(other);
      const foreign = (await (
        await other.auth.apiHandler.POST(
          new Request("http://localhost:3200/api/core-platform/v1/auth/token", {
            method: "POST",
            headers: { authorization: `Bearer ${otherWorld.key}`, "content-type": "application/json" },
            body: "{}",
          }),
        )
      ).json()) as { token: string };
      expect(await authenticateRequest(setup.auth, bearer(foreign.token))).toBeNull();

      const { privateKey } = await generateKeyPair("ES256");
      const es256 = await new SignJWT({ ...decodeJwt(token) })
        .setProtectedHeader({ alg: "ES256", kid: decodeProtectedHeader(token).kid })
        .sign(privateKey);
      expect(await authenticateRequest(setup.auth, bearer(es256))).toBeNull();
      const none = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${payload}.`;
      expect(await authenticateRequest(setup.auth, bearer(none))).toBeNull();
    });

    it("lets the database refuse a personal token that lasts more than a year", async () => {
      const setup = createTestAuth(database());
      const { org, user } = await world(setup);
      const row = {
        id: crypto.randomUUID(),
        org_id: org.id,
        user_id: user.id,
        name: "Forever",
        key_prefix: "acp_forever1",
        key_hash: "a".repeat(64),
      };
      expect(await outcome(make.insert("api_keys", { ...row, expires_at: new Date(Date.now() + 400 * DAY) }))).toBe(
        PG.checkViolation,
      );
      expect(await outcome(make.insert("api_keys", { ...row, expires_at: null }))).toBe(PG.checkViolation);
      await expect(
        createPersonalToken(admin(setup), {
          userId: String(user.id),
          orgId: String(org.id),
          name: "x",
          expiresAt: new Date(Date.now() + 400 * DAY),
          viaSsoSession: false,
        }),
      ).rejects.toMatchObject({ code: "invalid" });
    });

    it("answers revoking another person's token like a missing one, and leaves it working (Principle IX)", async () => {
      const setup = createTestAuth(database());
      const { personal, personalId } = await world(setup);
      const stranger = await make.user();
      await expect(
        revokePersonalToken(admin(setup), { id: personalId, userId: String(stranger.id) }),
      ).rejects.toMatchObject({ code: "not-found" });
      await expect(
        revokePersonalToken(admin(setup), { id: crypto.randomUUID(), userId: String(stranger.id) }),
      ).rejects.toMatchObject({ code: "not-found" });
      expect(await authenticateRequest(setup.auth, bearer(personal))).not.toBeNull();
    });
  });

  describe("SSO-required orgs (FR-022c)", () => {
    async function ssoOrg(setup: TestAuth) {
      const base = await world(setup);
      await database().query(
        "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'sso')",
        [base.org.id, `sso-${String(base.org.id).slice(-12)}.example.com`],
      );
      return base;
    }

    it("refuses a personal token created without an SSO session", async () => {
      const setup = createTestAuth(database());
      const { org, user, personal } = await ssoOrg(setup);
      // Created before the org required SSO, and not from an SSO session.
      expect(await authenticateRequest(setup.auth, bearer(personal))).toBeNull();
      await expect(
        createPersonalToken(admin(setup), {
          userId: String(user.id),
          orgId: String(org.id),
          name: "x",
          expiresAt: new Date(Date.now() + DAY),
          viaSsoSession: false,
        }),
      ).rejects.toMatchObject({ code: "sso-required" });
    });

    it("stops a token 30 days after its owner's last SSO sign-in, and starts it again after the next one", async () => {
      const setup = createTestAuth(database());
      const { org, user } = await ssoOrg(setup);
      await database().query(
        "update core_platform.org_members set last_sso_at = now() where org_id = $1 and user_id = $2",
        [org.id, user.id],
      );
      const { token } = await createPersonalToken(admin(setup), {
        userId: String(user.id),
        orgId: String(org.id),
        name: "SSO CLI",
        expiresAt: new Date(Date.now() + 90 * DAY),
        viaSsoSession: true,
      });
      expect(await authenticateRequest(setup.auth, bearer(token))).not.toBeNull();
      await database().query(
        "update core_platform.org_members set last_sso_at = now() - interval '31 days' where org_id = $1 and user_id = $2",
        [org.id, user.id],
      );
      expect(await authenticateRequest(setup.auth, bearer(token))).toBeNull();
      await database().query(
        "update core_platform.org_members set last_sso_at = now() where org_id = $1 and user_id = $2",
        [org.id, user.id],
      );
      expect(await authenticateRequest(setup.auth, bearer(token))).not.toBeNull();
    });
  });
});
