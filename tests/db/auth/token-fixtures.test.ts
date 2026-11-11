/**
 * Fixtures for the Go verifier and the Python example (US5, research R15), signed by the real signer at a fixed time:
 * valid, expired, not yet valid, tampered, wrong issuer, alg "none", and tokens signed before and after a key
 * rotation, with the published keys before and after it.
 *
 * Fresh tokens differ on every run, so this writes go/auth/testdata only when the files are missing or
 * UPDATE_TOKEN_FIXTURES=1. Otherwise it checks that the committed fixtures still match the claim format.
 */
import { decodeJwt, decodeProtectedHeader } from "jose";
import { afterEach, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { apiCall } from "../api/call.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, createTestAuth, type TestAuth, withClock } from "./helpers.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const OUT = resolve(import.meta.dirname, "../../../go/auth/testdata");
const T0 = new Date("2027-01-01T00:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type TokenFixture = {
  name: string;
  token: string;
  /** When to verify it, as a test clock. */
  verifyAt: string;
  /** Which published keys the verifier starts with. */
  jwks: "before" | "after";
  valid: boolean;
  claims?: Record<string, unknown>;
};

describe("token fixtures", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let clock: ReturnType<typeof withClock> | undefined;
  afterEach(() => clock?.restore());

  const at = (time: Date) => {
    clock?.restore();
    clock = withClock(time);
  };
  const exchange = async (setup: TestAuth, base: string, key: string) => {
    if (base === BASE_URL) {
      // Through apiCall(), which checks the answer against the route's description (feature 008).
      const called = await apiCall(setup.auth, "POST", "/auth/token", { token: key, json: {} });
      expect(called.status).toBe(200);
      return (called.body as { token: string }).token;
    }
    const response = await setup.auth.apiHandler.POST(
      new Request(`${base}/api/core-platform/v1/auth/token`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  };
  const publishedKeys = async (setup: TestAuth) => (await apiCall(setup.auth, "GET", "/auth/jwks")).body;

  it("are signed by the real signer and match the claim format", async () => {
    const setup = createTestAuth(database());
    // Another installation's URL, sharing this database and so the same signing keys.
    const other = createTestAuth(database(), { baseURL: "http://localhost:3200" });
    const org = await make.org();
    const app = await make.app(org.id, { enabled_modules: ["insights"] });
    const account = await make.serviceAccount(org.id);
    const admin = { db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL };
    const { key } = await createServiceAccountKey(admin, {
      serviceAccountId: String(account.id),
      appId: String(app.id),
      name: "Fixtures",
    });

    at(new Date(T0.getTime() - 60 * MINUTE));
    const expired = await exchange(setup, BASE_URL, key);
    at(T0);
    const valid = await exchange(setup, BASE_URL, key);
    const wrongIssuer = await exchange(other, "http://localhost:3200", key);
    const before = await publishedKeys(setup);
    at(new Date(T0.getTime() + 10 * MINUTE));
    const notYetValid = await exchange(setup, BASE_URL, key);
    const rotatedAt = new Date(T0.getTime() + 31 * DAY);
    at(rotatedAt);
    const afterRotation = await exchange(setup, BASE_URL, key);
    const after = await publishedKeys(setup);
    clock?.restore();

    const [header, payload, signature] = valid.split(".");
    const tampered = `${header}.${Buffer.from(JSON.stringify({ ...decodeJwt(valid), org: crypto.randomUUID() })).toString("base64url")}.${signature}`;
    const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${payload}.`;
    expect(decodeProtectedHeader(afterRotation).kid).not.toBe(decodeProtectedHeader(valid).kid);
    expect((after as { keys: unknown[] }).keys).toHaveLength(2);

    const soon = (time: Date) => new Date(time.getTime() + MINUTE).toISOString();
    const claims = (token: string) => {
      const { sub, sub_type, org: tokenOrg, app: tokenApp, modules, via, exp, jti } = decodeJwt(token);
      return { sub, sub_type, org: tokenOrg, app: tokenApp, modules, via, exp, jti };
    };
    const cases: TokenFixture[] = [
      { name: "valid", token: valid, verifyAt: soon(T0), jwks: "before", valid: true, claims: claims(valid) },
      { name: "expired", token: expired, verifyAt: T0.toISOString(), jwks: "before", valid: false },
      { name: "not-yet-valid", token: notYetValid, verifyAt: T0.toISOString(), jwks: "before", valid: false },
      { name: "tampered", token: tampered, verifyAt: soon(T0), jwks: "before", valid: false },
      { name: "wrong-issuer", token: wrongIssuer, verifyAt: soon(T0), jwks: "before", valid: false },
      { name: "alg-none", token: none, verifyAt: soon(T0), jwks: "before", valid: false },
      {
        name: "signed-before-rotation",
        token: valid,
        verifyAt: soon(T0),
        jwks: "after",
        valid: true,
        claims: claims(valid),
      },
      {
        name: "signed-after-rotation",
        token: afterRotation,
        verifyAt: soon(rotatedAt),
        jwks: "before",
        valid: true,
        claims: claims(afterRotation),
      },
    ];
    const fixtures = { issuer: BASE_URL, cases };

    const file = join(OUT, "tokens.json");
    if (process.env.UPDATE_TOKEN_FIXTURES || !existsSync(file)) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(file, `${JSON.stringify(fixtures, null, 2)}\n`);
      writeFileSync(join(OUT, "jwks-before.json"), `${JSON.stringify(before, null, 2)}\n`);
      writeFileSync(join(OUT, "jwks-after.json"), `${JSON.stringify(after, null, 2)}\n`);
      return;
    }
    const committed = JSON.parse(readFileSync(file, "utf8")) as typeof fixtures;
    const shape = (value: typeof fixtures) => ({
      issuer: value.issuer,
      cases: value.cases.map((fixture) => ({
        name: fixture.name,
        jwks: fixture.jwks,
        valid: fixture.valid,
        claimNames: Object.keys(decodeJwt(fixture.token.split(".").length === 3 ? fixture.token : valid)).sort(),
      })),
    });
    expect(
      shape(committed),
      "The token format changed. Run: UPDATE_TOKEN_FIXTURES=1 pnpm test:db tests/db/auth/token-fixtures.test.ts",
    ).toEqual(shape(fixtures));
  });
});
