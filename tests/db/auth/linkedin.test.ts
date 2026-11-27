/**
 * Sign in with LinkedIn using OpenID Connect, with msw standing in for its token and profile endpoints, since a real
 * provider can't run in tests. A provider links only a verified email.
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { getEnabledProviders } from "../../../src/server/auth/social.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth } from "./helpers.ts";

type Profile = { id: string; email: string; emailVerified: boolean };
let profile: Profile;

function idToken(claims: Record<string, unknown>) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "RS256", kid: "test" })}.${encode({ iat: now, exp: now + 3600, ...claims })}.signature`;
}

const server = setupServer(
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

const PROVIDERS = {
  linkedin: { clientId: "linkedin-client", clientSecret: "linkedin-secret" },
};

describe("LinkedIn sign-in", () => {
  const database = migratedDatabase();
  beforeAll(() => server.listen({ onUnhandledFrame: "bypass" }));
  afterAll(() => server.close());
  let counter = 0;
  beforeEach(() => {
    counter++;
    profile = { id: `${2000 + counter}`, email: `linked-${counter}@example.com`, emailVerified: true };
  });

  async function start(setup: TestAuth, provider: "linkedin", person = browser(setup.auth)) {
    const begin = await person.post("/sign-in/social", { provider, callbackURL: "/", errorCallbackURL: "/sign-in" });
    expect(begin.status).toBe(200);
    const { url } = (await begin.json()) as { url: string };
    return { person, url: new URL(url), state: new URL(url).searchParams.get("state") ?? "" };
  }

  it("is offered when configured", () => {
    const setup = createTestAuth(database(), { socialProviders: PROVIDERS });
    expect(getEnabledProviders(setup.auth)).toEqual(["linkedin"]);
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
