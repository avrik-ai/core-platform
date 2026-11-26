/**
 * Sign in with Apple and with LinkedIn, with msw standing in for each provider's token and profile endpoints, since
 * real providers can't run in tests. Apple: its form-post callback from its own origin only, the name it sends on the
 * first sign-in only, and the client secret core-platform made. LinkedIn: OpenID Connect, linking only a verified email.
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { APPLE_ORIGIN } from "../../../src/server/auth/apple.ts";
import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { getEnabledProviders } from "../../../src/server/auth/social.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth } from "./helpers.ts";
import { generateKeyPairSync } from "node:crypto";

type Profile = { id: string; email: string; emailVerified: boolean };
let profile: Profile;
let appleSecrets: string[] = [];

function idToken(claims: Record<string, unknown>) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "RS256", kid: "test" })}.${encode({ iat: now, exp: now + 3600, ...claims })}.signature`;
}

const server = setupServer(
  http.post("https://appleid.apple.com/auth/token", async ({ request }) => {
    appleSecrets.push(new URLSearchParams(await request.text()).get("client_secret") ?? "");
    return HttpResponse.json({
      access_token: "apple-token",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: idToken({
        iss: APPLE_ORIGIN,
        aud: "com.example.console",
        sub: profile.id,
        email: profile.email,
        email_verified: String(profile.emailVerified),
        is_private_email: "true",
      }),
    });
  }),
  http.post("https://www.linkedin.com/oauth/v2/accessToken", () =>
    HttpResponse.json({
      access_token: "linkedin-token",
      expires_in: 3600,
      token_type: "Bearer",
      id_token: idToken({ iss: "https://www.linkedin.com/oauth", aud: "linkedin-client", sub: profile.id }),
    }),
  ),
  http.get("https://api.linkedin.com/v2/userinfo", () =>
    HttpResponse.json({
      sub: profile.id,
      name: "Linked Person",
      given_name: "Linked",
      family_name: "Person",
      email: profile.email,
      email_verified: profile.emailVerified,
    }),
  ),
);

// Made for this test only, in memory: nothing here is a key Apple issued.
const appleKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
const PROVIDERS = {
  apple: { clientId: "com.example.console", teamId: "ABCDE12345", keyId: "KEY1234567", privateKey: appleKey },
  linkedin: { clientId: "linkedin-client", clientSecret: "linkedin-secret" },
};

describe("Apple and LinkedIn sign-in", () => {
  const database = migratedDatabase();
  beforeAll(() => server.listen({ onUnhandledFrame: "bypass" }));
  afterAll(() => server.close());
  let counter = 0;
  beforeEach(() => {
    counter++;
    appleSecrets = [];
    profile = { id: `${2000 + counter}`, email: `relay-${counter}@privaterelay.appleid.com`, emailVerified: true };
  });

  async function start(setup: TestAuth, provider: "apple" | "linkedin", person = browser(setup.auth)) {
    const begin = await person.post("/sign-in/social", { provider, callbackURL: "/", errorCallbackURL: "/sign-in" });
    expect(begin.status).toBe(200);
    const { url } = (await begin.json()) as { url: string };
    return { person, url: new URL(url), state: new URL(url).searchParams.get("state") ?? "" };
  }

  /** Apple returns with a form post from its own origin, which the callback turns into a redirect. */
  async function appleSignIn(setup: TestAuth, user?: { name: { firstName: string; lastName: string } }) {
    const { person, url, state } = await start(setup, "apple");
    expect(url.searchParams.get("response_mode")).toBe("form_post");
    const form = new URLSearchParams({ code: "apple-code", state, ...(user ? { user: JSON.stringify(user) } : {}) });
    const posted = await person.request("/callback/apple", {
      method: "POST",
      headers: { origin: APPLE_ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(posted.status).toBe(302);
    const callback = await person.get(posted.headers.get("location") ?? "");
    return { person, location: callback.headers.get("location") ?? "" };
  }

  it("offers both when configured", () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    expect(getEnabledProviders(setup.auth)).toEqual(["apple", "linkedin"]);
  });

  it("Apple: a new person gets the name Apple sent the first time, and keeps it when Apple sends none", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    const first = await appleSignIn(setup, { name: { firstName: "Ada", lastName: "Lovelace" } });
    expect(first.location).toBe("/");
    expect(await resolveSessionIdentity(setup.auth, first.person.headers())).not.toBeNull();
    const query = () =>
      database().query<{ name: string; email_verified: boolean }>(
        "select name, email_verified from core_platform.users where email = $1",
        [profile.email],
      );
    expect(await query()).toEqual([{ name: "Ada Lovelace", email_verified: true }]);

    const again = await appleSignIn(setup);
    expect(again.location).toBe("/");
    expect(await query()).toEqual([{ name: "Ada Lovelace", email_verified: true }]);
  });

  it("Apple: the token request carries the client secret core-platform made", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    await appleSignIn(setup, { name: { firstName: "Grace", lastName: "Hopper" } });
    const [secret] = appleSecrets;
    const [header, claims] = (secret ?? "")
      .split(".")
      .slice(0, 2)
      .map((part) => JSON.parse(Buffer.from(part, "base64url").toString()));
    expect(header).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(claims).toMatchObject({ iss: "ABCDE12345", sub: "com.example.console", aud: APPLE_ORIGIN });
  });

  it("Apple: a form post from another origin isn't accepted, and Apple's origin isn't trusted elsewhere", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    const { person, state } = await start(setup, "apple");
    const elsewhere = await person.request("/callback/apple", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: "apple-code", state }).toString(),
    });
    expect(elsewhere.status).toBe(403);
    const other = await person.request("/sign-out", { method: "POST", headers: { origin: APPLE_ORIGIN } });
    expect(other.status).toBe(403);
  });

  it("LinkedIn: a new person is signed in, and an unverified email doesn't link to an existing account", async () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    profile = { id: "li-1", email: `linked-${counter}@example.com`, emailVerified: true };
    const { person, state } = await start(setup, "linkedin");
    const callback = await person.get(`/callback/linkedin?code=linkedin-code&state=${state}`);
    expect(callback.headers.get("location")).toBe("/");
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toMatchObject({
      principal: { type: "user", email: profile.email },
    });

    // Someone else's LinkedIn account claims the same email, unverified: no link and no session.
    profile = { ...profile, id: "li-2", emailVerified: false };
    const second = await start(setup, "linkedin");
    const refused = await second.person.get(`/callback/linkedin?code=linkedin-code&state=${second.state}`);
    expect(refused.headers.get("location")).toContain("error=");
    expect(await resolveSessionIdentity(setup.auth, second.person.headers())).toBeNull();
    const links = await database().query(
      "select provider_id from core_platform.accounts a join core_platform.users u on u.id = a.user_id where u.email = $1",
      [profile.email],
    );
    expect(links).toEqual([{ provider_id: "linkedin" }]);
  });
});
