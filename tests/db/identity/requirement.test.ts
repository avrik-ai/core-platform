/**
 * Requiring single sign-on: it needs a verified domain, a connection listing it and
 * every such connection passing its test, and an admin whose own session came through the org's connection. Once
 * required, password sign-in and reset for the domain answer SSO_REQUIRED with where to sign in instead.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { browser, PASSWORD } from "./console.ts";
import { API, sessionOf, ssoHarness, ssoMember, ssoOrg } from "./harness.ts";
import { oidcSignIn } from "./identity-providers.ts";

describe("requiring single sign-on", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  const require = (person: ReturnType<typeof browser>, domain: string, required: boolean) =>
    person.put(`${API}/org/domains/${domain}/sso-required`, { required });

  it("is refused with lockout when the admin didn't sign in through the org's connection", async () => {
    const org = await ssoOrg(harness);
    const refused = await require(org.admin, org.domain, true);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "lockout" });
    expect(
      await database().query("select 1 from core_platform.sign_in_requirements where domain = $1", [org.domain]),
    ).toEqual([]);
  });

  it("is refused for an unverified domain or one with no connection", async () => {
    const org = await ssoOrg(harness);
    const ssoAdmin = await ssoMember(harness, org, `admin@${org.domain}`, "platform:org-admin");
    const unverified = `pending-${org.domain}`;
    await ssoAdmin.post(`${API}/org/domains`, { domain: unverified });
    expect((await require(ssoAdmin, unverified, true)).status).toBe(422);
    const lonely = `lonely-${org.domain}`;
    const added = (await (await ssoAdmin.post(`${API}/org/domains`, { domain: lonely })).json()) as {
      record: { name: string; value: string };
    };
    harness.dns.publish(added.record.name, added.record.value);
    await ssoAdmin.post(`${API}/org/domains/${lonely}/verify`);
    const noConnection = await require(ssoAdmin, lonely, true);
    expect(noConnection.status).toBe(422);
    expect(((await noConnection.json()) as { message: string }).message).toContain("Connect an identity provider");
  });

  it("is refused with the test's reason when a connection fails its test, changing nothing", async () => {
    const org = await ssoOrg(harness);
    const ssoAdmin = await ssoMember(harness, org, `admin@${org.domain}`, "platform:org-admin");
    // The identity provider's discovery document moves away.
    const [row] = await database().query<{ oidc_config: string }>(
      "select oidc_config from core_platform.sso_providers where provider_id = $1",
      [org.providerId],
    );
    const config = JSON.parse(row?.oidc_config ?? "{}") as Record<string, unknown>;
    config.discoveryEndpoint = `${harness.oidc().issuer}/missing/.well-known/openid-configuration`;
    await database().query("update core_platform.sso_providers set oidc_config = $1 where provider_id = $2", [
      JSON.stringify(config),
      org.providerId,
    ]);
    const refused = await require(ssoAdmin, org.domain, true);
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { message: string; problems: string[] };
    expect(body.message).toContain("test failed");
    expect(body.problems[0]).toContain("discovery document");
    expect(
      await database().query("select 1 from core_platform.sign_in_requirements where domain = $1", [org.domain]),
    ).toEqual([]);
  });

  it("sends password sign-in and reset for the domain to single sign-on, and leaves other domains alone", async () => {
    const org = await ssoOrg(harness, { required: true });
    const signIn = await browser(harness.setup().cp).post("/sign-in/email", {
      email: `someone@${org.domain}`,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(403);
    expect(await signIn.json()).toMatchObject({ code: "SSO_REQUIRED", ssoUrl: `/sign-in?sso=${org.providerId}` });
    const reset = await browser(harness.setup().cp).post("/request-password-reset", {
      email: `someone@${org.domain}`,
      redirectTo: "/reset-password",
    });
    expect(await reset.json()).toMatchObject({ code: "SSO_REQUIRED" });
    const elsewhere = await browser(harness.setup().cp).post("/sign-in/email", {
      email: "someone@unrelated.example.org",
      password: PASSWORD,
    });
    expect(elsewhere.status).not.toBe(403);
    // Single sign-on still signs people in.
    const person = browser(harness.setup().cp);
    await oidcSignIn(harness.oidc(), person, org.providerId, `allowed@${org.domain}`);
    expect(await sessionOf(person)).toMatchObject({ session: { ssoProviderId: org.providerId } });
    const audit = await database().query<{ details: { required: boolean } }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:sso:required-changed'",
      [org.orgId],
    );
    expect(audit.map((row) => row.details.required)).toEqual([true]);
  });

  it("is lifted with platform:sso:remove, and passwords work again", async () => {
    const org = await ssoOrg(harness, { required: true });
    const admin = org.ssoAdmin ?? org.admin;
    expect((await require(admin, org.domain, false)).status).toBe(204);
    expect(
      await database().query("select 1 from core_platform.sign_in_requirements where domain = $1", [org.domain]),
    ).toEqual([]);
    const signIn = await browser(harness.setup().cp).post("/sign-in/email", {
      email: `someone@${org.domain}`,
      password: PASSWORD,
    });
    expect(signIn.status).not.toBe(403);
    const audit = await database().query<{ details: { required: boolean } }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:sso:required-changed' order by at, id",
      [org.orgId],
    );
    expect(audit.map((row) => row.details.required)).toEqual([true, false]);
  });
});
