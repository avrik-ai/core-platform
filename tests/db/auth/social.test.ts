/**
 * US2: Google, GitHub and Microsoft sign-in (FR-009, FR-010), with msw replaying each provider's documented token and
 * profile responses, since real providers can't run in tests (research R10).
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { getEnabledProviders, getSignInMethods } from "../../../src/server/auth/social.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth } from "./helpers.ts";

type Profile = { id: string; email: string; name: string | null; emailVerified: boolean };
let profile: Profile;

/** An unsigned JWT, as the providers' token endpoints return id_token, which Better Auth decodes. */
function idToken(claims: Record<string, unknown>) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", kid: "test" })}.${encode({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}.signature`;
}

const server = setupServer(
  http.post("https://github.com/login/oauth/access_token", () =>
    HttpResponse.json({ access_token: "github-token", token_type: "bearer", scope: "read:user,user:email" }),
  ),
  http.get("https://api.github.com/user", () =>
    HttpResponse.json({
      id: Number(profile.id),
      login: "octo",
      name: profile.name,
      email: profile.email,
      avatar_url: null,
    }),
  ),
  http.get("https://api.github.com/user/emails", () =>
    HttpResponse.json([
      { email: profile.email, primary: true, verified: profile.emailVerified, visibility: "private" },
    ]),
  ),
  http.post("https://oauth2.googleapis.com/token", () =>
    HttpResponse.json({
      access_token: "google-token",
      expires_in: 3600,
      token_type: "Bearer",
      id_token: idToken({
        iss: "https://accounts.google.com",
        aud: "google-client",
        sub: profile.id,
        email: profile.email,
        email_verified: profile.emailVerified,
        name: profile.name,
      }),
    }),
  ),
  http.post("https://login.microsoftonline.com/common/oauth2/v2.0/token", () =>
    HttpResponse.json({
      access_token: "microsoft-token",
      expires_in: 3600,
      token_type: "Bearer",
      id_token: idToken({
        iss: "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
        aud: "microsoft-client",
        sub: profile.id,
        oid: profile.id,
        email: profile.email,
        email_verified: profile.emailVerified,
        name: profile.name,
      }),
    }),
  ),
  http.get(/https:\/\/graph\.microsoft\.com\/.*/, () => new HttpResponse(null, { status: 404 })),
);

const PROVIDERS = {
  google: { clientId: "google-client", clientSecret: "google-secret" },
  github: { clientId: "github-client", clientSecret: "github-secret" },
  microsoft: { clientId: "microsoft-client", clientSecret: "microsoft-secret" },
};

describe("social sign-in", () => {
  const database = migratedDatabase();
  beforeAll(() => server.listen({ onUnhandledFrame: "bypass" }));
  afterAll(() => server.close());
  let counter = 0;
  beforeEach(() => {
    counter++;
    profile = {
      id: String(1000 + counter),
      email: `social-${counter}@example.com`,
      name: "Social Person",
      emailVerified: true,
    };
  });

  async function socialSignIn(setup: TestAuth, provider: keyof typeof PROVIDERS, person = browser(setup.auth)) {
    const start = await person.post("/sign-in/social", { provider, callbackURL: "/", errorCallbackURL: "/sign-in" });
    expect(start.status).toBe(200);
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");
    const callback = await person.get(`/callback/${provider}?code=test-code&state=${state}`);
    return { person, callback, location: callback.headers.get("location") ?? "" };
  }

  for (const provider of ["google", "github", "microsoft"] as const) {
    it(`${provider}: a new person gets a verified account and is signed in, with no role assignments`, async () => {
      const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
      const { person, location } = await socialSignIn(setup, provider);
      expect(location).toBe("/");
      const identity = await resolveSessionIdentity(setup.auth, person.headers());
      expect(identity?.principal).toMatchObject({ type: "user", email: profile.email });
      const [user] = await database().query<{ id: string; email_verified: boolean }>(
        "select id, email_verified from core_platform.users where email = $1",
        [profile.email],
      );
      expect(user?.email_verified).toBe(true);
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [user?.id]),
      ).toEqual([]);
    });
  }

  it("links a verified provider email to an existing account instead of creating a second one", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    const existing = browser(setup.auth);
    await existing.post("/sign-up/email", { email: profile.email, password: "correct horse battery staple" });
    await existing.get(setup.mail.lastTo(profile.email)?.links[0] ?? "");
    await socialSignIn(setup, "github");
    const accounts = await database().query<{ provider_id: string }>(
      `select a.provider_id from core_platform.accounts a join core_platform.users u on u.id = a.user_id
        where u.email = $1 order by 1`,
      [profile.email],
    );
    expect(accounts.map((account) => account.provider_id)).toEqual(["credential", "github"]);
    expect(await database().query("select 1 from core_platform.users where email = $1", [profile.email])).toHaveLength(
      1,
    );
  });

  it("doesn't link an unverified provider email to an existing account", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    const existing = browser(setup.auth);
    await existing.post("/sign-up/email", { email: profile.email, password: "correct horse battery staple" });
    await existing.get(setup.mail.lastTo(profile.email)?.links[0] ?? "");
    profile.emailVerified = false;
    const { person, location } = await socialSignIn(setup, "github");
    expect(location).toContain("error=");
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
    const accounts = await database().query(
      `select 1 from core_platform.accounts a join core_platform.users u on u.id = a.user_id
        where u.email = $1 and a.provider_id = 'github'`,
      [profile.email],
    );
    expect(accounts).toEqual([]);
  });

  for (const provider of ["google", "github", "microsoft"] as const) {
    it(`${provider}: makes no account from an email the provider hasn't verified`, async () => {
      const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
      profile.emailVerified = false;
      const { person, location } = await socialSignIn(setup, provider);
      expect(location).toContain("error=email_not_verified");
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
      // No account waits, linked to this provider identity, for the address's owner to verify it.
      expect(await database().query("select 1 from core_platform.users where email = $1", [profile.email])).toEqual([]);
      expect(setup.mail.lastTo(profile.email)).toBeUndefined();
      // The address's owner still signs up the usual way, and the provider identity isn't linked to them.
      const owner = browser(setup.auth);
      await owner.post("/sign-up/email", { email: profile.email, password: "correct horse battery staple" });
      await owner.get(setup.mail.lastTo(profile.email)?.links[0] ?? "");
      const again = await socialSignIn(setup, provider);
      expect(await resolveSessionIdentity(setup.auth, again.person.headers())).toBeNull();
      expect(
        await database().query(
          `select 1 from core_platform.accounts a join core_platform.users u on u.id = a.user_id
            where u.email = $1 and a.provider_id <> 'credential'`,
          [profile.email],
        ),
      ).toEqual([]);
    });
  }

  it("gives a GitHub account with no display name its login as a name", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    profile.name = null;
    await socialSignIn(setup, "github");
    const [user] = await database().query<{ name: string }>("select name from core_platform.users where email = $1", [
      profile.email,
    ]);
    expect(user?.name).toBe("octo");
  });

  it("fills in a name from the email when a provider sends none at all", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    profile.name = null;
    await socialSignIn(setup, "google");
    const [user] = await database().query<{ name: string }>("select name from core_platform.users where email = $1", [
      profile.email,
    ]);
    expect(user?.name).toBe(profile.email.split("@")[0]);
  });

  it("offers and accepts only configured providers", async () => {
    const setup = createTestAuth(database(), { socialProviders: { github: PROVIDERS.github } });
    expect(getEnabledProviders(setup.auth)).toEqual(["github"]);
    const response = await browser(setup.auth).post("/sign-in/social", { provider: "google", callbackURL: "/" });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("offers only the chosen methods, and a provider left out answers as if it weren't configured", async () => {
    const setup = createTestAuth(database(), {
      socialProviders: PROVIDERS,
      signIn: { methods: ["email", "google"] },
    });
    expect(getSignInMethods(setup.auth)).toEqual(["email", "google"]);
    expect(getEnabledProviders(setup.auth)).toEqual(["google"]);
    const response = await browser(setup.auth).post("/sign-in/social", { provider: "github", callbackURL: "/" });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("with email off, refuses every password route alike, and still signs in with a provider", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS, signIn: { methods: ["github"] } });
    const client = browser(setup.auth);
    const known = await socialSignIn(setup, "github");
    const email = profile.email;
    for (const [path, body] of [
      ["/sign-in/email", { email, password: "a-long-password-123" }],
      ["/sign-in/email", { email: "nobody@example.com", password: "a-long-password-123" }],
      ["/sign-up/email", { email: "new@example.com", password: "a-long-password-123", name: "New" }],
      ["/request-password-reset", { email, redirectTo: "/reset-password" }],
      ["/reset-password", { token: "x", newPassword: "a-long-password-123" }],
    ] as const) {
      const response = await client.post(path, body);
      expect(response.status, path).toBe(404);
    }
    expect(await resolveSessionIdentity(setup.auth, known.person.headers())).not.toBeNull();
  });

  it("without self sign-up, refuses a new social account but lets an existing linked one in", async () => {
    const open = createTestAuth(database(), { socialProviders: PROVIDERS });
    await socialSignIn(open, "github");
    const closed = createTestAuth(database(), { socialProviders: PROVIDERS, selfSignUp: false });
    const again = await socialSignIn(closed, "github");
    expect(await resolveSessionIdentity(closed.auth, again.person.headers())).not.toBeNull();

    profile = { id: "9999", email: "stranger@example.com", name: "Stranger", emailVerified: true };
    const stranger = await socialSignIn(closed, "github");
    expect(stranger.location).toContain("error=signup_disabled");
    expect(await database().query("select 1 from core_platform.users where email = 'stranger@example.com'")).toEqual(
      [],
    );
  });
});
