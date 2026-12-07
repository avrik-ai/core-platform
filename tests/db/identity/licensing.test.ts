/**
 * Licensing single sign-on and SCIM, where a product does (`licensing: { feature }`). With no license, reading works and
 * changes are refused; a refused action answers 404, as any action the caller can't take. Past grace, nobody is locked
 * out: single sign-on and SCIM keep working, settings can be read and removed and a requirement lifted, but connections,
 * domains and tokens can't be added or changed, nor single sign-on required.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { FEATURE, fixtures } from "./console.ts";
import { API, connectionBody, sessionOf, ssoHarness, ssoMember, ssoOrg } from "./harness.ts";
import { scimClient } from "./scim-client.ts";

describe("licensing single sign-on and SCIM", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database, { licensing: { feature: FEATURE } });

  it("lets an unlicensed org read, and refuses changes", async () => {
    const make = fixtures(harness.setup());
    const org = await make.org();
    const { person: admin } = await make.person(org.id, "platform:org-admin");
    expect((await admin.get(`${API}/org/domains`)).status).toBe(200);
    expect((await admin.get(`${API}/org/sso/providers`)).status).toBe(200);
    expect((await admin.get(`${API}/org/scim/tokens`)).status).toBe(200);
    expect((await admin.post(`${API}/org/domains`, { domain: "unlicensed.example.com" })).status).toBe(404);
    expect(
      (
        await admin.post(
          `${API}/org/sso/providers`,
          connectionBody(harness, "oidc", "unlicensed", ["unlicensed.example.com"]),
        )
      ).status,
    ).toBe(404);
    expect((await admin.post(`${API}/org/scim/tokens`, { name: "Okta" })).status).toBe(404);
  });

  it("keeps sign-in and SCIM working past grace, with settings read-only and removable", async () => {
    const setup = harness.setup();
    const org = await ssoOrg(harness, { required: true, license: true });
    // Single sign-on is required, so the admin who signed in through it acts.
    const admin = org.ssoAdmin ?? org.admin;
    const created = await admin.post(`${API}/org/scim/tokens`, { name: "Okta" });
    expect(created.status).toBe(201);
    const { id: tokenId, token } = (await created.json()) as { id: string; token: string };
    // The license ended yesterday, with no grace: the read-only stage.
    await fixtures(setup).expireLicense(org.orgId);

    const member = await ssoMember(harness, org, `late@${org.domain}`);
    expect((await sessionOf(member))?.session?.ssoProviderId).toBe(org.providerId);
    const scim = scimClient(setup.cp, token);
    expect((await scim.createUser(`scim-late@${org.domain}`)).status).toBe(201);

    expect((await admin.get(`${API}/org/sso/providers`)).status).toBe(200);
    expect((await admin.get(`${API}/org/domains`)).status).toBe(200);
    expect(
      (
        await admin.put(
          `${API}/org/sso/providers/${org.providerId}`,
          connectionBody(harness, "oidc", org.providerId, [org.domain]),
        )
      ).status,
    ).toBe(404);
    expect((await admin.post(`${API}/org/domains`, { domain: `more-${org.domain}` })).status).toBe(404);
    expect((await admin.post(`${API}/org/scim/tokens`, { name: "Another" })).status).toBe(404);

    // Removing: lifting the requirement, then the token and the connection.
    expect((await admin.put(`${API}/org/domains/${org.domain}/sso-required`, { required: false })).status).toBe(204);
    expect((await admin.put(`${API}/org/domains/${org.domain}/sso-required`, { required: true })).status).toBe(404);
    expect((await admin.delete(`${API}/org/scim/tokens/${tokenId}`)).status).toBe(204);
    expect((await admin.delete(`${API}/org/sso/providers/${org.providerId}`)).status).toBe(204);
    expect((await admin.delete(`${API}/org/domains/${org.domain}`)).status).toBe(204);
  });
});
