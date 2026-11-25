/** API keys, passwords, sign-in links and token-signing keys written with SQL sign nobody in. */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { generateKey, verifyCredential } from "../../../../src/server/auth/credentials.ts";
import { resolveSessionIdentity } from "../../../../src/server/auth/identity.ts";
import { browser, createTestAuth, type TestAuth } from "../../auth/helpers.ts";
import { factories } from "../../factories.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, tamperAlerts } from "./support.ts";

const PASSWORD = "correct horse battery staple";

describe("attack: credentials written with SQL", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function person(setup: TestAuth, email: string) {
    const visitor = browser(setup.auth);
    expect((await visitor.post("/sign-up/email", { email, password: PASSWORD, name: "Ada" })).status).toBe(200);
    expect((await visitor.get(setup.mail.lastTo(email)?.links[0] ?? "")).status).toBeLessThan(400);
    const [row] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    return { visitor, id: row?.id as string };
  }

  it("a key whose hash was inserted with SQL is refused, as is one copied from another key's row", async () => {
    forgetRecentTamper();
    const org = await make.org();
    const account = await make.serviceAccount(org.id);
    const own = generateKey();
    await database().tamper(
      `insert into core_platform.api_keys (id, org_id, service_account_id, name, key_prefix, key_hash, expires_at)
       values ($1, $2, $3, 'Made up', $4, $5, now() + interval '30 days')`,
      [newId(), org.id, account.id, own.prefix, own.hash],
    );
    expect(await verifyCredential(database().db as never, own.key)).toBeNull();

    const real = generateKey();
    const key = await make.apiKey(org.id, account.id, { key_prefix: real.prefix, key_hash: real.hash });
    expect(await verifyCredential(database().db as never, real.key)).not.toBeNull();
    const copy = generateKey();
    await database().tamper(
      `insert into core_platform.api_keys (id, org_id, service_account_id, name, key_prefix, key_hash, expires_at, seal)
       select $2, org_id, service_account_id, 'Copy', $3, $4, expires_at, seal from core_platform.api_keys where id = $1`,
      [key.id, newId(), copy.prefix, copy.hash],
    );
    expect(await verifyCredential(database().db as never, copy.key)).toBeNull();
    expect(await tamperAlerts(database(), { table: "api_keys" })).not.toEqual([]);
  });

  it("a password hash copied onto another account doesn't sign in to it", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database(), { selfSignUp: true });
    await person(setup, "attacker@example.com");
    const victim = await person(setup, "victim@example.com");
    await database().tamper(
      `update core_platform.accounts set password = (
         select a.password from core_platform.accounts a join core_platform.users u on u.id = a.user_id
          where u.email = 'attacker@example.com' and a.provider_id = 'credential')
        where user_id = $1 and provider_id = 'credential'`,
      [victim.id],
    );
    const signIn = await browser(setup.auth).post("/sign-in/email", {
      email: "victim@example.com",
      password: PASSWORD,
    });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
    expect(await tamperAlerts(database(), { table: "accounts" })).not.toEqual([]);
  });

  it("an email address changed with SQL signs nobody in, and a session pointed at someone else is refused", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database(), { selfSignUp: true });
    const attacker = await person(setup, "mallory@example.com");
    const victim = await person(setup, "alice@example.com");
    // The attacker's own session, pointed at the victim.
    expect(await resolveSessionIdentity(setup.auth, attacker.visitor.headers())).not.toBeNull();
    await database().tamper("update core_platform.sessions set user_id = $1 where user_id = $2", [
      victim.id,
      attacker.id,
    ]);
    expect(await resolveSessionIdentity(setup.auth, attacker.visitor.headers())).toBeNull();
    // The victim's address changed to one the attacker reads.
    await database().tamper("update core_platform.users set email = 'mallory+alice@example.com' where id = $1", [
      victim.id,
    ]);
    const signIn = await browser(setup.auth).post("/sign-in/email", {
      email: "mallory+alice@example.com",
      password: PASSWORD,
    });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
    expect(await tamperAlerts(database(), { table: "users" })).not.toEqual([]);
    expect(await tamperAlerts(database(), { table: "sessions" })).not.toEqual([]);
  });

  it("a password reset record inserted with SQL resets nothing", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database(), { selfSignUp: true });
    const victim = await person(setup, "reset-victim@example.com");
    // A link record of the platform's own kind, for a token the attacker made up.
    const token = `made-up-${newId()}`;
    const { createHash } = await import("node:crypto");
    await database().tamper(
      `insert into core_platform.verifications (id, identifier, value, expires_at)
       values ($1, $2, $3, now() + interval '1 hour'), ($4, $5, $6, now() + interval '1 hour')`,
      [
        newId(),
        `core-platform:link:${createHash("sha256").update(token).digest("hex")}`,
        `reset-password:${victim.id}`,
        newId(),
        `reset-password:${token}`,
        victim.id,
      ],
    );
    const reset = await browser(setup.auth).post("/reset-password", { token, newPassword: "an attacker's passphrase" });
    expect(reset.status).toBeGreaterThanOrEqual(400);
    const signIn = await browser(setup.auth).post("/sign-in/email", {
      email: "reset-victim@example.com",
      password: "an attacker's passphrase",
    });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
  });

  it("a third-party sign-in linked to someone with SQL doesn't sign in as them", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database(), { selfSignUp: true });
    const victim = await person(setup, "linked@example.com");
    await database().tamper(
      `insert into core_platform.accounts (id, user_id, account_id, provider_id) values ($1, $2, 'attacker-github', 'github')`,
      [newId(), victim.id],
    );
    // Any sign-in for the victim now refuses to create a session, until the record is removed.
    const signIn = await browser(setup.auth).post("/sign-in/email", {
      email: "linked@example.com",
      password: PASSWORD,
    });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
    expect(await tamperAlerts(database(), { table: "accounts" })).not.toEqual([]);
  });
});
