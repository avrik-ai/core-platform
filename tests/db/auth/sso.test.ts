/**
 * US6: enterprise SSO (FR-014 to FR-018), with an injectable DNS resolver and oauth2-mock-server as the OIDC identity
 * provider. SAML is in sso-saml.test.ts.
 */
import { OAuth2Server } from "oauth2-mock-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type AdminContext,
  addOrgDomain,
  addSsoProvider,
  removeOrgDomain,
  removeSsoProvider,
  setSsoRequired,
  verifyOrgDomain,
} from "../../../src/server/auth/admin.ts";
import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { factories, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("SSO", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const idp = new OAuth2Server();
  let claims: Record<string, unknown> = {};

  beforeAll(async () => {
    await idp.issuer.keys.generate("RS256");
    await idp.start(0, "localhost");
    idp.service.on("beforeTokenSigning", (token) => Object.assign(token.payload, claims));
    idp.service.on("beforeUserinfo", (userInfo) => Object.assign(userInfo.body, claims));
  });
  afterAll(() => idp.stop());

  /**
   * The mock identity provider runs on localhost, which Better Auth refuses to call unless its origin is trusted, as
   * an installation with an internal identity provider would configure it.
   */
  const ssoAuth = (options: Parameters<typeof createTestAuth>[1] = {}) =>
    createTestAuth(database(), { trustedOrigins: [new URL(String(idp.issuer.url)).origin], ...options });

  /** DNS for the tests: whatever TXT records they publish. */
  const dns = new Map<string, string[]>();
  const admin = (setup: TestAuth): AdminContext => ({
    db: internalsOf(setup.auth).environment.db,
    baseURL: BASE_URL,
    source: "cli",
    resolveTxt: async (name) => (dns.get(name) ?? []).map((value) => [value]),
    trustedOrigins: [new URL(String(idp.issuer.url)).origin],
  });

  let counter = 0;
  /** An org with a verified domain, an OIDC connection for it, and optionally SSO required. */
  async function ssoOrg(setup: TestAuth, options: { required?: boolean } = {}) {
    counter++;
    const org: Row = await make.org();
    const domain = `sso${counter}-${String(org.id).slice(-8)}.example.com`;
    const providerId = `oidc-${counter}-${String(org.id).slice(-6)}`;
    const record = await addOrgDomain(admin(setup), { orgId: String(org.id), domain });
    dns.set(record.txtName, [record.txtValue]);
    expect(await verifyOrgDomain(admin(setup), { orgId: String(org.id), domain })).toBe("verified");
    await addSsoProvider(admin(setup), {
      orgId: String(org.id),
      providerId,
      domains: [domain],
      oidc: { issuer: String(idp.issuer.url), clientId: "core-platform", clientSecret: "client-secret-value" },
    });
    if (options.required) await setSsoRequired(admin(setup), { orgId: String(org.id), domain, required: true });
    return { org, domain, providerId };
  }

  /** Signs in through the OIDC provider as `email`, following the redirects a browser would. */
  async function oidcSignIn(setup: TestAuth, providerId: string, email: string, person = browser(setup.auth)) {
    claims = { sub: `idp-${email}`, email, email_verified: true, name: "SSO Person" };
    const start = await person.post("/sign-in/sso", { providerId, callbackURL: "/", errorCallbackURL: "/sign-in" });
    const body = (await start.json()) as { url?: string; code?: string };
    if (!body.url) return { person, start, location: "", body };
    const authorize = await fetch(body.url, { redirect: "manual" });
    const callback = authorize.headers.get("location") ?? "";
    const response = await person.get(callback);
    return { person, start, location: response.headers.get("location") ?? "", response, body };
  }

  describe("domains (FR-014)", () => {
    it("give a TXT record, and verify only when it matches", async () => {
      const setup = ssoAuth();
      const org = await make.org();
      const record = await addOrgDomain(admin(setup), { orgId: String(org.id), domain: "Proof.Example.com" });
      expect(record.txtName).toBe("_core-platform-verification.proof.example.com");
      dns.set(record.txtName, ["something else"]);
      expect(await verifyOrgDomain(admin(setup), { orgId: String(org.id), domain: "proof.example.com" })).toBe(
        "not-found",
      );
      dns.set(record.txtName, ["something else", record.txtValue]);
      expect(await verifyOrgDomain(admin(setup), { orgId: String(org.id), domain: "proof.example.com" })).toBe(
        "verified",
      );
    });

    it("belong to one org: another org can't add or verify one it holds", async () => {
      const setup = ssoAuth();
      const [owner, other] = [await make.org(), await make.org()];
      await addOrgDomain(admin(setup), { orgId: String(owner.id), domain: "held.example.com" });
      await expect(
        addOrgDomain(admin(setup), { orgId: String(other.id), domain: "held.example.com" }),
      ).rejects.toMatchObject({ code: "taken" });
      await expect(
        verifyOrgDomain(admin(setup), { orgId: String(other.id), domain: "held.example.com" }),
      ).rejects.toMatchObject({ code: "not-found" });
    });

    it("can't require SSO until verified", async () => {
      const setup = ssoAuth();
      const org = await make.org();
      await addOrgDomain(admin(setup), { orgId: String(org.id), domain: "unverified.example.com" });
      await expect(
        setSsoRequired(admin(setup), { orgId: String(org.id), domain: "unverified.example.com", required: true }),
      ).rejects.toMatchObject({ code: "invalid" });
    });

    it("can't be removed while a connection lists them; once removed, another org can claim them; removal is audited", async () => {
      const setup = ssoAuth();
      const { org, domain, providerId } = await ssoOrg(setup);
      expect(await removeOrgDomain(admin(setup), { orgId: String(org.id), domain })).toBe("in-use");
      await removeSsoProvider(admin(setup), { orgId: String(org.id), providerId });
      expect(await removeOrgDomain(admin(setup), { orgId: String(org.id), domain })).toBe("removed");
      const next = await make.org();
      const record = await addOrgDomain(admin(setup), { orgId: String(next.id), domain });
      dns.set(record.txtName, [record.txtValue]);
      expect(await verifyOrgDomain(admin(setup), { orgId: String(next.id), domain })).toBe("verified");
      const [audit] = await database().query(
        "select 1 from core_platform.audit_log where action = 'platform:sso:domain-removed' and org_id = $1",
        [org.id],
      );
      expect(audit).toBeDefined();
    });

    it("record each configuration change once, with the org, and never a client secret", async () => {
      const setup = ssoAuth();
      const { org } = await ssoOrg(setup, { required: true });
      const rows = await database().query<{ action: string; source: string }>(
        "select action, source from core_platform.audit_log where org_id = $1 and action like 'platform:sso:%' order by id",
        [org.id],
      );
      expect(rows.map((row) => row.action)).toEqual([
        "platform:sso:domain-added",
        "platform:sso:domain-verified",
        "platform:sso:provider-added",
        "platform:sso:required-changed",
      ]);
      expect(new Set(rows.map((row) => row.source))).toEqual(new Set(["cli"]));
      const all = await database().query("select details from core_platform.audit_log where org_id = $1", [org.id]);
      expect(JSON.stringify(all)).not.toContain("client-secret-value");
    });
  });

  describe("OIDC sign-in", () => {
    it("creates the account and membership the first time, with no role assignments (FR-017), and sets last_sso_at", async () => {
      const setup = ssoAuth({ selfSignUp: false });
      const { org, domain, providerId } = await ssoOrg(setup);
      const email = `first@${domain}`;
      const { person, location } = await oidcSignIn(setup, providerId, email);
      expect(location).toBe("/");
      const identity = await resolveSessionIdentity(setup.auth, person.headers());
      expect(identity).toMatchObject({ principal: { email }, orgId: org.id });
      expect(identity?.ssoProviderId).toBe(providerId);
      const [member] = await database().query<{ user_id: string; last_sso_at: Date | null }>(
        "select m.user_id, m.last_sso_at from core_platform.org_members m join core_platform.users u on u.id = m.user_id where u.email = $1",
        [email],
      );
      expect(member?.last_sso_at).toBeInstanceOf(Date);
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [member?.user_id]),
      ).toEqual([]);
    });

    it("links an existing person with the same email instead of creating another", async () => {
      const setup = ssoAuth();
      const { domain, providerId } = await ssoOrg(setup);
      const email = `existing@${domain}`;
      const before = browser(setup.auth);
      await before.post("/sign-up/email", { email, password: PASSWORD });
      await oidcSignIn(setup, providerId, email);
      expect(await database().query("select 1 from core_platform.users where email = $1", [email])).toHaveLength(1);
    });

    it("refuses just-in-time provisioning for an email outside the org's domains", async () => {
      const setup = ssoAuth();
      const { providerId } = await ssoOrg(setup);
      const { person, location } = await oidcSignIn(setup, providerId, "stranger@elsewhere.example.org");
      expect(location).toContain("error");
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
      expect(
        await database().query("select 1 from core_platform.users where email = 'stranger@elsewhere.example.org'"),
      ).toEqual([]);
    });

    it("never signs in a person from another org's domain, even if the identity provider says so", async () => {
      const setup = ssoAuth();
      const victim = await ssoOrg(setup);
      const attacker = await ssoOrg(setup);
      const email = `victim@${victim.domain}`;
      await oidcSignIn(setup, victim.providerId, email);
      const { person } = await oidcSignIn(setup, attacker.providerId, email);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
    });

    it("tells people when the identity provider can't be reached, and lets them in no other way", async () => {
      const setup = ssoAuth();
      const org: Row = await make.org();
      const domain = `down-${String(org.id).slice(-8)}.example.com`;
      const record = await addOrgDomain(admin(setup), { orgId: String(org.id), domain });
      dns.set(record.txtName, [record.txtValue]);
      await verifyOrgDomain(admin(setup), { orgId: String(org.id), domain });
      // Adding it reads the discovery document, so an unreachable provider can't be added at all...
      await expect(
        addSsoProvider(admin(setup), {
          orgId: String(org.id),
          providerId: `down-${String(org.id).slice(-6)}`,
          domains: [domain],
          oidc: { issuer: "http://localhost:1", clientId: "x", clientSecret: "y" },
        }),
      ).rejects.toMatchObject({ code: "invalid" });
      // ...and one that goes down later is stored with endpoints that no longer answer.
      await database().query(
        `insert into core_platform.sso_providers (id, provider_id, org_id, issuer, domain, oidc_config, domain_verified)
         values (gen_random_uuid(), $1, $2, 'http://localhost:1', $3, $4, true)`,
        [
          `down-${String(org.id).slice(-6)}`,
          org.id,
          domain,
          JSON.stringify({
            issuer: "http://localhost:1",
            clientId: "x",
            clientSecret: "y",
            pkce: true,
            discoveryEndpoint: "http://localhost:1/.well-known/openid-configuration",
            authorizationEndpoint: "http://localhost:1/authorize",
            tokenEndpoint: "http://localhost:1/token",
            jwksEndpoint: "http://localhost:1/jwks",
          }),
        ],
      );
      await setSsoRequired(admin(setup), { orgId: String(org.id), domain, required: true });
      const start = await browser(setup.auth).post("/sign-in/sso", {
        providerId: `down-${String(org.id).slice(-6)}`,
        callbackURL: "/",
      });
      expect(start.status).toBeGreaterThanOrEqual(400);
      const password = await browser(setup.auth).post("/sign-in/email", { email: `x@${domain}`, password: PASSWORD });
      expect(password.status).toBe(403);
    });
  });

  describe("SSO-required domains (FR-016)", () => {
    it("send email sign-in and password reset to SSO", async () => {
      const setup = ssoAuth();
      const { domain, providerId } = await ssoOrg(setup, { required: true });
      const signIn = await browser(setup.auth).post("/sign-in/email", { email: `a@${domain}`, password: PASSWORD });
      expect(signIn.status).toBe(403);
      expect(await signIn.json()).toMatchObject({ code: "SSO_REQUIRED", ssoUrl: `/sign-in?sso=${providerId}` });
      const reset = await browser(setup.auth).post("/request-password-reset", {
        email: `a@${domain}`,
        redirectTo: "/reset-password",
      });
      expect(await reset.json()).toMatchObject({ code: "SSO_REQUIRED" });
    });

    it("don't count password attempts toward the account lockout, so nobody can lock SSO users out", async () => {
      const setup = ssoAuth();
      const { domain } = await ssoOrg(setup, { required: true });
      for (let attempt = 0; attempt < 12; attempt++) {
        const response = await browser(setup.auth).post("/sign-in/email", {
          email: `locked-out@${domain}`,
          password: "wrong password!!",
        });
        // Not 429: the 11th would be refused as too many attempts if refused sign-ins were counted.
        expect(response.status).toBe(403);
      }
    });

    it("refuse a session after email verification, for someone who signed up before SSO was required", async () => {
      const setup = ssoAuth();
      const { org, domain } = await ssoOrg(setup);
      const email = `early@${domain}`;
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email, password: PASSWORD });
      await setSsoRequired(admin(setup), { orgId: String(org.id), domain, required: true });
      await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
    });

    it("allow SSO sign-in", async () => {
      const setup = ssoAuth();
      const { domain, providerId } = await ssoOrg(setup, { required: true });
      const { person } = await oidcSignIn(setup, providerId, `allowed@${domain}`);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).not.toBeNull();
    });
  });

  it("requires a session from the org's own provider to switch into an SSO-required org (FR-018)", async () => {
    const setup = ssoAuth();
    const required = await ssoOrg(setup, { required: true });
    const plain = await make.org();
    // Someone in both orgs, signed in with a password through their other email domain.
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email: "both@example.com", password: PASSWORD });
    const [user] = await database().query<{ id: string }>(
      "select id from core_platform.users where email = 'both@example.com'",
    );
    await make.orgMember(plain.id, user?.id);
    await make.orgMember(required.org.id, user?.id);
    await person.get(setup.mail.lastTo("both@example.com")?.links[0] ?? "");
    const refused = await person.post("/core-platform/switch-org", { orgId: required.org.id });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "SSO_REQUIRED", ssoUrl: `/sign-in?sso=${required.providerId}` });
    expect((await person.post("/core-platform/switch-org", { orgId: plain.id })).status).toBe(200);
  });

  it("keeps the plugin's own provider management endpoints off", async () => {
    const setup = ssoAuth();
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email: "register@example.com", password: PASSWORD });
    await person.get(setup.mail.lastTo("register@example.com")?.links[0] ?? "");
    for (const path of ["/sso/register", "/sso/update-provider", "/sso/delete-provider", "/sso/verify-domain"]) {
      expect(
        (await person.post(path, { providerId: "x", issuer: "https://x.example", domain: "x.example" })).status,
      ).toBe(404);
    }
  });
});
