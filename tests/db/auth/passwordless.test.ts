/**
 * Installations without passwords, and who a social provider may create an account for. With self sign-up off, a
 * provider creates an account only for an email it verified that has a pending invitation, however the sign-in asks
 * (`requestSignUp` included). With email off, password routes answer "not found" for every address, removed and
 * suspended people's included; a person with a password signs in through a provider that verifies their email; and an
 * invited address joins through a provider. msw stands in for GitHub.
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { acceptInvitation, inviteMembers } from "../../../src/server/directory/invitations.ts";
import { accessFor, builtInRole, createTestDirectory, inviteToken, sessionFor, worlds } from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser } from "./helpers.ts";

let profile: { id: string; email: string; verified: boolean };

const server = setupServer(
  http.post("https://github.com/login/oauth/access_token", () =>
    HttpResponse.json({ access_token: "github-token", token_type: "bearer", scope: "read:user,user:email" }),
  ),
  http.get("https://api.github.com/user", () =>
    HttpResponse.json({ id: Number(profile.id), login: "octo", name: "Octo", email: profile.email, avatar_url: null }),
  ),
  http.get("https://api.github.com/user/emails", () =>
    HttpResponse.json([{ email: profile.email, primary: true, verified: profile.verified, visibility: "private" }]),
  ),
);

const GITHUB = { github: { clientId: "github-client", clientSecret: "github-secret" } };

describe("sign-in without passwords, and provider sign-up", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);
  beforeAll(() => server.listen({ onUnhandledFrame: "bypass" }));
  afterAll(() => server.close());
  let counter = 0;
  beforeEach(() => {
    counter++;
    profile = { id: String(5000 + counter), email: `passwordless-${counter}@example.com`, verified: true };
  });

  const closed = async (methods: ("email" | "github")[] = ["github"]) => {
    const setup = createTestDirectory(
      database(),
      {},
      { socialProviders: GITHUB, selfSignUp: false, signIn: { methods } },
    );
    await setup.authz.syncBuiltIns();
    return setup;
  };

  async function githubSignIn(setup: Awaited<ReturnType<typeof closed>>, extra: Record<string, unknown> = {}) {
    const person = browser(setup.authz.auth);
    const start = await person.post("/sign-in/social", { provider: "github", callbackURL: "/", ...extra });
    expect(start.status).toBe(200);
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state");
    const callback = await person.get(`/callback/github?code=test-code&state=${state}`);
    return { person, location: callback.headers.get("location") ?? "" };
  }
  const usersWith = (email: string) =>
    database().query<{ id: string }>("select id from core_platform.users where email = $1", [email]);

  it("refuses a new account without an invitation, even when the sign-in asks to sign up", async () => {
    const setup = await closed(["email", "github"]);
    for (const extra of [{}, { requestSignUp: true }]) {
      const { location } = await githubSignIn(setup, extra);
      expect(location).toContain("error=signup_disabled");
      expect(await usersWith(profile.email)).toEqual([]);
    }
  });

  it("creates an invited address's account through a provider that verifies it, and the invitation is accepted", async () => {
    const setup = await closed();
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    await inviteMembers(accessFor(setup, user, org.id), { emails: [profile.email], roles: [] });

    const { person, location } = await githubSignIn(setup);
    expect(location).toBe("/");
    const identity = await resolveSessionIdentity(setup.authz.auth, person.headers());
    expect(identity?.principal).toMatchObject({ type: "user", email: profile.email });
    const [created] = await usersWith(profile.email);
    const joined = await acceptInvitation(
      sessionFor({ id: created?.id, email: profile.email, name: "Octo" }),
      setup.directory,
      inviteToken(setup.mail, profile.email),
    );
    expect(joined.orgId).toBe(org.id);
  });

  it("doesn't create an invited address's account when the provider hasn't verified it", async () => {
    const setup = await closed();
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    await inviteMembers(accessFor(setup, user, org.id), { emails: [profile.email], roles: [] });
    profile.verified = false;
    const { location } = await githubSignIn(setup);
    expect(location).toContain("error=email_not_verified");
    expect(await usersWith(profile.email)).toEqual([]);
  });

  it("with email off, signs a person with a password in through a provider that verifies their email", async () => {
    const person = await make.user({ email: profile.email, email_verified: true });
    await make.insert("accounts", {
      id: crypto.randomUUID(),
      user_id: person.id,
      account_id: person.id,
      provider_id: "credential",
      password: "not-a-real-hash",
    });
    const setup = await closed();
    const signedIn = await githubSignIn(setup);
    expect(signedIn.location).toBe("/");
    const identity = await resolveSessionIdentity(setup.authz.auth, signedIn.person.headers());
    expect(identity?.principal).toMatchObject({ type: "user", email: profile.email });
    expect(await usersWith(profile.email)).toEqual([{ id: person.id }]);
  });

  it("with email off, answers every password route the same, a suspended person's address included", async () => {
    const suspended = await make.user({ email: `suspended-${counter}@example.com`, status: "suspended" });
    const setup = await closed();
    const client = browser(setup.authz.auth);
    for (const email of [String(suspended.email), "nobody@example.com"]) {
      const response = await client.post("/sign-in/email", { email, password: "a-long-password-123" });
      expect(response.status, email).toBe(404);
    }
  });
});
