/**
 * A sign-in provider from an extension (feature 012, US2, task T034): signing in through it records the provider on
 * the session; setting a requirement needs the admin's own session to meet it (lockout); once set, password sign-in
 * and reset are refused with a pointer to the provider, while the provider still signs people in; a provider that fails
 * refuses only its own sign-in; and a provider can't let in someone core's requirement check refused.
 */
import { describe, expect, it } from "vitest";

import { SignInRequirementError, setRequirement } from "../../../src/server/auth/requirements.ts";
import { getSignInOptions } from "../../../src/server/auth/social.ts";
import { defineExtension } from "../../../src/server/extensions/define-extension.ts";
import { testCertificate } from "../../extensions/certificates.ts";
import {
  TEST_LIMITED_PATH,
  TEST_PROVIDER,
  TEST_SIGN_IN_PATH,
  TEST_UNLIMITED_PATH,
  testExtension,
  testProvider,
  testProviderFaults,
} from "../../extensions/test-extension.ts";
import { browser, createTestAuth } from "../auth/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("a sign-in provider from an extension", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const providers = testExtension.signIn.providers;

  async function setup() {
    const auth = createTestAuth(database(), { extensions: [testExtension] });
    const org = await make.org();
    const domain = `ext-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.test`;
    const email = `ana@${domain}`;
    await browser(auth.auth).post("/sign-up/email", { email, password: PASSWORD });
    await database().query("update core_platform.users set email_verified = true where email = $1", [email]);
    const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    await make.orgMember(org.id, user?.id);
    return { auth, org, domain, email, userId: String(user?.id) };
  }

  const sessionProvider = async (userId: string) =>
    (
      await database().query<{ sso_provider_id: string | null }>(
        "select sso_provider_id from core_platform.sessions where user_id = $1 order by created_at desc limit 1",
        [userId],
      )
    )[0]?.sso_provider_id ?? null;

  it("sets Better Auth's rate limits for its own paths, and turns them off where it says", async () => {
    const setup = createTestAuth(database(), { extensions: [testExtension] });
    const person = browser(setup.auth);
    const limited: number[] = [];
    for (let index = 0; index < 3; index++) limited.push((await person.get(TEST_LIMITED_PATH)).status);
    expect(limited).toEqual([200, 200, 429]);
    // Better Auth's own default, 100 a minute, would refuse some of these.
    for (let index = 0; index < 120; index++) expect((await person.get(TEST_UNLIMITED_PATH)).status).toBe(200);
  });

  it("offers its option on the sign-in screen", () => {
    const { auth } = createTestAuth(database(), { extensions: [testExtension] });
    expect(getSignInOptions(auth)).toEqual([testProvider.option]);
    expect(getSignInOptions(createTestAuth(database()).auth)).toEqual([]);
  });

  it("records the provider on sessions it signs in", async () => {
    const { auth, email, userId } = await setup();
    expect((await browser(auth.auth).post(TEST_SIGN_IN_PATH, { email })).status).toBe(200);
    expect(await sessionProvider(userId)).toBe(TEST_PROVIDER);
    expect((await browser(auth.auth).post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    expect(await sessionProvider(userId)).toBeNull();
  });

  it("refuses a requirement from a session that doesn't meet it, then enforces one that does", async () => {
    const { auth, org, domain, email, userId } = await setup();
    const input = {
      orgId: String(org.id),
      domain,
      provider: TEST_PROVIDER,
      actor: { type: "user" as const, id: userId },
    };
    await expect(
      setRequirement(database().db as never, providers, { ...input, session: { providerId: null, email } }),
    ).rejects.toMatchObject({ code: "lockout" });
    await expect(
      setRequirement(database().db as never, providers, { ...input, provider: "nope", session: null }),
    ).rejects.toBeInstanceOf(SignInRequirementError);

    await setRequirement(database().db as never, providers, {
      ...input,
      session: { providerId: TEST_PROVIDER, email },
    });
    const [audit] = await database().query(
      "select actor_id, details from core_platform.audit_log where org_id = $1 and action = 'platform:signin:requirement-set'",
      [org.id],
    );
    expect(audit).toEqual({ actor_id: userId, details: { domain, provider: TEST_PROVIDER } });

    const refused = await browser(auth.auth).post("/sign-in/email", { email, password: PASSWORD });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "SSO_REQUIRED", ssoUrl: `/sign-in?sso=${TEST_PROVIDER}` });
    expect((await browser(auth.auth).post("/request-password-reset", { email })).status).toBe(403);

    const before = Date.now();
    expect((await browser(auth.auth).post(TEST_SIGN_IN_PATH, { email })).status).toBe(200);
    const [member] = await database().query<{ last_sso_at: Date }>(
      "select last_sso_at from core_platform.org_members where org_id = $1 and user_id = $2",
      [org.id, userId],
    );
    expect(member?.last_sso_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("refuses only the sign-in whose provider fails", async () => {
    const { auth, email } = await setup();
    testProviderFaults.failNext = true;
    const broken = await browser(auth.auth).post(TEST_SIGN_IN_PATH, { email });
    expect(broken.status).not.toBe(200);
    expect((await browser(auth.auth).post(TEST_SIGN_IN_PATH, { email })).status).toBe(200);
    const fine = await setup();
    expect(
      (await browser(fine.auth.auth).post("/sign-in/email", { email: fine.email, password: PASSWORD })).status,
    ).toBe(200);
  });

  it("can't let in someone core's requirement check refused", async () => {
    const { org, domain, email } = await setup();
    // A provider that says every session meets its requirement still can't meet another provider's.
    const lenient = defineExtension({
      id: "lenient",
      version: "1.0.0",
      certificate: testCertificate({ id: "lenient" }),
      signIn: {
        providers: [
          {
            id: "lenient",
            sessionCreate: async () => ({ providerId: "lenient" }),
            satisfies: async () => true,
          },
        ],
      },
    });
    const auth = createTestAuth(database(), { extensions: [testExtension, lenient] });
    await database().query(
      "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, $3)",
      [org.id, domain, TEST_PROVIDER],
    );
    const refused = await browser(auth.auth).post("/sign-in/email", { email, password: PASSWORD });
    expect(refused.status).toBe(403);
  });
});
