/**
 * Signing in through single sign-on: OIDC and SAML connections sign in people from
 * their org's verified domains, creating the account and a membership with no roles on the first sign-in, and refuse
 * everything else without creating anything.
 */
import { describe, expect, it } from "vitest";

import { SECRET_PURPOSE } from "../../../src/server/identity/sso/connections.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser, PASSWORD } from "./console.ts";
import { API, connectionBody, sessionOf, ssoHarness, ssoOrg, verifiedDomain } from "./harness.ts";
import { oidcSignIn, postSamlResponse, samlSignIn } from "./identity-providers.ts";

describe("single sign-on", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  const accounts = (email: string) => database().query("select 1 from core_platform.users where email = $1", [email]);

  async function membership(email: string) {
    const [row] = await database().query<{ id: string; user_id: string; org_id: string; managed_by: string | null }>(
      `select m.id, m.user_id, m.org_id, m.managed_by from core_platform.org_members m
       join core_platform.users u on u.id = m.user_id where u.email = $1`,
      [email],
    );
    return row;
  }

  describe("through OIDC", () => {
    it("creates the account, email verified, and a membership with no roles that isn't managed, audited", async () => {
      const org = await ssoOrg(harness);
      const email = `first@${org.domain}`;
      const person = browser(harness.setup().cp);
      const { location } = await oidcSignIn(harness.oidc(), person, org.providerId, email);
      expect(location).toBe("/");
      expect(await sessionOf(person)).toMatchObject({
        session: { ssoProviderId: org.providerId, activeOrgId: org.orgId },
        user: { email, emailVerified: true },
      });
      const member = await membership(email);
      expect(member).toMatchObject({ org_id: org.orgId, managed_by: null });
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [member?.user_id]),
      ).toEqual([]);
      const audit = await database().query<{ action: string }>(
        "select action from core_platform.audit_log where org_id = $1 and action = 'platform:signin:member-joined'",
        [org.orgId],
      );
      expect(audit).toHaveLength(1);
    });

    it("signs in an existing, verified person without creating another account", async () => {
      const org = await ssoOrg(harness);
      const email = `existing@${org.domain}`;
      const before = browser(harness.setup().cp);
      await before.post("/sign-up/email", { email, password: PASSWORD });
      await before.get(harness.setup().mail.lastTo(email)?.links[0] ?? "");
      const person = browser(harness.setup().cp);
      await oidcSignIn(harness.oidc(), person, org.providerId, email);
      expect(await sessionOf(person)).toMatchObject({ session: { ssoProviderId: org.providerId } });
      expect(await accounts(email)).toHaveLength(1);
    });

    it("refuses an email outside the org's domains, creating nothing", async () => {
      const org = await ssoOrg(harness);
      const person = browser(harness.setup().cp);
      const { location } = await oidcSignIn(harness.oidc(), person, org.providerId, "stranger@elsewhere.example.org");
      expect(location).toContain("error");
      expect(await sessionOf(person)).toBeNull();
      expect(await accounts("stranger@elsewhere.example.org")).toEqual([]);
    });

    // One org, two identity providers: the contractors' provider mustn't sign in, or create, the staff domain's people.
    it("signs in through a connection only people of the domains it was added for", async () => {
      const org = await ssoOrg(harness);
      const contractors = `contractors-${org.domain}`;
      await verifiedDomain(harness, org.admin, contractors);
      const second = `${org.providerId}-b`;
      const added = await org.admin.post(
        `${API}/org/sso/providers`,
        connectionBody(harness, "oidc", second, [contractors]),
      );
      expect(added.status).toBe(201);

      // Someone not yet known, asserted by the other domain's provider: no account, no session.
      const ceo = `ceo@${org.domain}`;
      const forged = browser(harness.setup().cp);
      const { location } = await oidcSignIn(harness.oidc(), forged, second, ceo);
      expect(location).toContain("error");
      expect(await sessionOf(forged)).toBeNull();
      expect(await accounts(ceo)).toEqual([]);

      // Each connection still signs in its own domain's people.
      const staff = browser(harness.setup().cp);
      await oidcSignIn(harness.oidc(), staff, org.providerId, ceo);
      expect(await sessionOf(staff)).toMatchObject({ session: { ssoProviderId: org.providerId } });
      const contractor = browser(harness.setup().cp);
      await oidcSignIn(harness.oidc(), contractor, second, `pat@${contractors}`);
      expect(await sessionOf(contractor)).toMatchObject({ session: { ssoProviderId: second } });
    });

    it("never signs someone in through another org's connection, even when the identity provider says so", async () => {
      const victim = await ssoOrg(harness);
      const attacker = await ssoOrg(harness);
      const email = `victim@${victim.domain}`;
      await oidcSignIn(harness.oidc(), browser(harness.setup().cp), victim.providerId, email);
      const person = browser(harness.setup().cp);
      await oidcSignIn(harness.oidc(), person, attacker.providerId, email);
      expect(await sessionOf(person)).toBeNull();
    });

    it("refuses sign-in through a connection whose secret can't be decrypted, and says to enter it again", async () => {
      const org = await ssoOrg(harness);
      const [row] = await database().query<{ oidc_config: string }>(
        "select oidc_config from core_platform.sso_providers where provider_id = $1",
        [org.providerId],
      );
      const config = JSON.parse(row?.oidc_config ?? "{}") as Record<string, unknown>;
      // Text encrypted for another purpose reads like text encrypted under an older auth secret: unreadable.
      const services = (await import("../../../src/server/identity/services.ts")).services();
      config.clientSecret = await services.secrets.encrypt(`${SECRET_PURPOSE}-other`, "client-secret-value");
      await database().query("update core_platform.sso_providers set oidc_config = $1 where provider_id = $2", [
        JSON.stringify(config),
        org.providerId,
      ]);
      const person = browser(harness.setup().cp);
      const { start } = await oidcSignIn(harness.oidc(), person, org.providerId, `locked@${org.domain}`);
      expect(start.status).toBeGreaterThanOrEqual(400);
      expect(await sessionOf(person)).toBeNull();
      const listed = (await (await org.admin.get(`${API}/org/sso/providers`)).json()) as {
        items: { id: string; secretUnreadable: boolean }[];
      };
      expect(listed.items.find((item) => item.id === org.providerId)?.secretUnreadable).toBe(true);
    });
  });

  describe("through SAML", () => {
    it("signs in with a signed response, creating the account and membership", async () => {
      const org = await ssoOrg(harness, { protocol: "saml" });
      const email = `saml@${org.domain}`;
      const person = browser(harness.setup().cp);
      const { location } = await samlSignIn(harness.saml(), person, org.providerId, email);
      expect(location).not.toContain("error");
      expect(await sessionOf(person)).toMatchObject({
        session: { ssoProviderId: org.providerId, activeOrgId: org.orgId },
        user: { email, emailVerified: true },
      });
      expect(await membership(email)).toMatchObject({ org_id: org.orgId, managed_by: null });
    });

    it.each([
      ["tampered", { tamper: (xml: string) => xml.replaceAll("real@", "fake@") }, "fake@"],
      ["expired", { signAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }, "real@"],
      ["for another service provider", { audience: "https://other-sp.example.test" }, "real@"],
    ])("refuses a %s response, creating nothing", async (_name, options, prefix) => {
      const org = await ssoOrg(harness, { protocol: "saml" });
      const person = browser(harness.setup().cp);
      await samlSignIn(harness.saml(), person, org.providerId, `real@${org.domain}`, options);
      expect(await sessionOf(person)).toBeNull();
      expect(await accounts(`${prefix}${org.domain}`)).toEqual([]);
    });

    // The same provider and key, signing with RSA-SHA1.
    it("refuses a response signed with SHA-1", async () => {
      const org = await ssoOrg(harness, { protocol: "saml" });
      const email = `sha1@${org.domain}`;
      const person = browser(harness.setup().cp);
      const saml = harness.saml();
      const { location } = await samlSignIn({ ...saml, idp: saml.sha1 }, person, org.providerId, email);
      expect(location).not.toBe("/");
      expect(await sessionOf(person)).toBeNull();
      expect(await accounts(email)).toEqual([]);
    });

    it("accepts a response only in the browser that started the sign-in", async () => {
      const org = await ssoOrg(harness, { protocol: "saml" });
      const email = `flow@${org.domain}`;
      // Someone starts a sign-in as themselves and stops before the last step, to have another browser finish it.
      const starter = browser(harness.setup().cp);
      const { form } = await samlSignIn(harness.saml(), starter, org.providerId, email, { hold: true });
      const other = browser(harness.setup().cp);
      // A cross-site post carries no cookie, so the console has the browser post the form again from its own address.
      const first = await postSamlResponse(other, org.providerId, form);
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toContain("text/html");
      expect(first.headers.get("content-security-policy")).toContain("form-action 'self'");
      const page = await first.text();
      expect(page).toContain(`/sso/saml2/sp/acs/${org.providerId}?again=1`);
      expect(page).toContain(`name="RelayState" value="${form.RelayState}"`);
      // Posted again, this browser still has no cookie for the flow: it isn't signed in to the other person's account.
      const second = await postSamlResponse(other, org.providerId, form, { again: true });
      expect(second.status).toBe(302);
      expect(second.headers.get("location")).toContain("error=invalid_state");
      expect(await sessionOf(other)).toBeNull();
      // The browser that started the sign-in finishes it.
      const done = await postSamlResponse(starter, org.providerId, form);
      expect(done.headers.get("location")).toBe("/");
      expect(await sessionOf(starter)).not.toBeNull();
    });

    it("refuses a replayed response", async () => {
      const org = await ssoOrg(harness, { protocol: "saml" });
      const first = browser(harness.setup().cp);
      const { form } = await samlSignIn(harness.saml(), first, org.providerId, `replay@${org.domain}`);
      expect(await sessionOf(first)).not.toBeNull();
      // In the same browser, which holds the flow's cookie, so it's the response itself that's refused.
      await first.post("/sign-out", {});
      expect(await sessionOf(first)).toBeNull();
      await samlSignIn(harness.saml(), first, org.providerId, `replay@${org.domain}`, { replay: form });
      expect(await sessionOf(first)).toBeNull();
    });
  });

  it("keeps the plugin's own connection management endpoints off", async () => {
    const org = await ssoOrg(harness);
    for (const path of ["/sso/register", "/sso/update-provider", "/sso/delete-provider", "/sso/verify-domain"]) {
      const response = await org.admin.post(path, {
        providerId: "x",
        issuer: "https://x.example",
        domain: "x.example",
      });
      expect(response.status).toBe(404);
    }
  });
});
