/**
 * Single sign-on connections: OIDC from discovery, SAML
 * from metadata, client secrets stored encrypted and never returned, edits checked against `base`, and no change that
 * would leave a domain that requires single sign-on without a connection.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { API, connectionBody, ssoHarness, ssoOrg, verifiedDomain } from "./harness.ts";

type Listed = { items: { id: string; protocol: string; issuer: string; domains: string[]; base: string }[] };

describe("single sign-on connections", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  const stored = async (providerId: string) => {
    const [row] = await database().query<{ oidc_config: string | null; saml_config: string | null; user_id: string }>(
      "select oidc_config, saml_config, user_id from core_platform.sso_providers where provider_id = $1",
      [providerId],
    );
    return row;
  };
  const audited = async (orgId: string) =>
    (
      await database().query<{ action: string; details: unknown }>(
        "select action, details from core_platform.audit_log where org_id = $1 and action like 'platform:sso:provider-%' order by at, id",
        [orgId],
      )
    ).map((row) => row.action);

  it("adds an OIDC connection from the issuer's discovery document, storing the secret encrypted", async () => {
    const org = await ssoOrg(harness);
    const row = await stored(org.providerId);
    const config = JSON.parse(row?.oidc_config ?? "{}") as Record<string, unknown>;
    expect(config).toMatchObject({
      issuer: harness.oidc().issuer,
      clientId: "core-platform",
      secretFormat: "v1",
      tokenEndpoint: `${harness.oidc().issuer}/token`,
      jwksEndpoint: `${harness.oidc().issuer}/jwks`,
      pkce: true,
    });
    expect(row?.oidc_config).not.toContain("client-secret-value");
    expect(row?.user_id).toBeTruthy();
    const listed = await org.admin.get(`${API}/org/sso/providers`);
    const text = await listed.text();
    expect(text).not.toContain("client-secret-value");
    expect(text).not.toContain(String(config.clientSecret));
    expect((JSON.parse(text) as Listed).items).toEqual([
      expect.objectContaining({
        id: org.providerId,
        protocol: "oidc",
        domains: [org.domain],
        clientId: "core-platform",
      }),
    ]);
    expect(await audited(org.orgId)).toEqual(["platform:sso:provider-added"]);
    const details = await database().query("select details from core_platform.audit_log where org_id = $1", [
      org.orgId,
    ]);
    expect(JSON.stringify(details)).not.toContain("client-secret-value");
  });

  it("refuses an OIDC issuer whose discovery document names another issuer", async () => {
    const org = await ssoOrg(harness);
    const response = await org.admin.post(`${API}/org/sso/providers`, {
      ...connectionBody(harness, "oidc", "wrong-issuer", [org.domain]),
      config: {
        issuer: `${harness.oidc().issuer}/other`,
        clientId: "x",
        clientSecret: "y",
        discoveryEndpoint: `${harness.oidc().issuer}/.well-known/openid-configuration`,
      },
    });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { message: string }).message).toContain("issuer");
  });

  // People's browsers are sent to the sign-in address, so one that isn't a web address would run on the console's site.
  it("refuses SAML metadata whose sign-in address isn't a web address", async () => {
    const org = await ssoOrg(harness);
    const body = connectionBody(harness, "saml", "script-saml", [org.domain]) as { config: { metadata: string } };
    const response = await org.admin.post(`${API}/org/sso/providers`, {
      ...body,
      config: { metadata: body.config.metadata.replace(/Location="[^"]+"/, 'Location="javascript:alert(1)//"') },
    });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { message: string }).message).toContain("https");
    expect(await stored("script-saml")).toBeUndefined();
  });

  it("refuses an identity provider on a private address unless it's trusted", async () => {
    const org = await ssoOrg(harness);
    const response = await org.admin.post(`${API}/org/sso/providers`, {
      id: "private-idp",
      domains: [org.domain],
      kind: "oidc",
      config: { issuer: "http://10.0.0.1", clientId: "x", clientSecret: "y" },
    });
    expect(response.status).toBe(422);
  });

  it("adds a SAML connection from metadata, with the console's callback addresses", async () => {
    const org = await ssoOrg(harness, { protocol: "saml" });
    const config = JSON.parse((await stored(org.providerId))?.saml_config ?? "{}") as Record<string, unknown>;
    expect(config).toMatchObject({
      issuer: "https://idp.example.test/saml",
      entryPoint: "https://idp.example.test/sso",
      callbackUrl: `http://localhost:3100/api/auth/sso/saml2/sp/acs/${org.providerId}`,
      audience: `http://localhost:3100/api/auth/sso/saml2/sp/metadata?providerId=${org.providerId}`,
      wantAssertionsSigned: true,
    });
  });

  it("refuses unverified domains, another org's id, and metadata without a sign-in address", async () => {
    const org = await ssoOrg(harness);
    const unverified = await org.admin.post(`${API}/org/domains`, { domain: `pending-${org.domain}` });
    expect(unverified.status).toBe(201);
    const refused = await org.admin.post(
      `${API}/org/sso/providers`,
      connectionBody(harness, "oidc", `pending-${org.providerId}`, [`pending-${org.domain}`]),
    );
    expect(refused.status).toBe(422);
    const other = await ssoOrg(harness);
    const taken = await other.admin.post(
      `${API}/org/sso/providers`,
      connectionBody(harness, "oidc", org.providerId, [other.domain]),
    );
    expect(taken.status).toBe(409);
    const metadata = await org.admin.post(`${API}/org/sso/providers`, {
      id: `bad-${org.providerId}`,
      domains: [org.domain],
      kind: "saml",
      config: { metadata: "<EntityDescriptor/>" },
    });
    expect(metadata.status).toBe(422);
  });

  it("edits a connection with its base, keeping the stored secret when none is sent, and refuses a stale edit", async () => {
    const org = await ssoOrg(harness);
    const before = JSON.parse((await stored(org.providerId))?.oidc_config ?? "{}") as { clientSecret: string };
    const [listed] = ((await (await org.admin.get(`${API}/org/sso/providers`)).json()) as Listed).items;
    const second = `second-${org.domain}`;
    await verifiedDomain(harness, org.admin, second);
    const edit = {
      domains: [org.domain, second],
      base: listed?.base,
      kind: "oidc",
      config: { issuer: harness.oidc().issuer, clientId: "renamed-client" },
    };
    const changed = await org.admin.put(`${API}/org/sso/providers/${org.providerId}`, edit);
    expect(changed.status).toBe(200);
    expect(((await changed.json()) as Listed).items[0]).toMatchObject({
      domains: [org.domain, second],
      clientId: "renamed-client",
    });
    const after = JSON.parse((await stored(org.providerId))?.oidc_config ?? "{}") as { clientSecret: string };
    expect(after.clientSecret).not.toContain("client-secret-value");
    expect(after.clientSecret).not.toBe("");
    expect(before.clientSecret).not.toBe("");
    // The stored secret is kept only for the identity provider it was entered for.
    const [current] = ((await (await org.admin.get(`${API}/org/sso/providers`)).json()) as Listed).items;
    const moved = await org.admin.put(`${API}/org/sso/providers/${org.providerId}`, {
      ...edit,
      base: current?.base,
      config: { issuer: "https://another-idp.example.test", clientId: "renamed-client" },
    });
    expect(moved.status).toBe(422);
    expect(((await moved.json()) as { message: string }).message).toContain("client secret again");
    const elsewhere = await org.admin.put(`${API}/org/sso/providers/${org.providerId}`, {
      ...edit,
      base: current?.base,
      config: {
        issuer: harness.oidc().issuer,
        clientId: "renamed-client",
        discoveryEndpoint: "https://another-idp.example.test/.well-known/openid-configuration",
      },
    });
    expect(elsewhere.status).toBe(422);
    expect(JSON.parse((await stored(org.providerId))?.oidc_config ?? "{}")).toMatchObject({
      issuer: harness.oidc().issuer,
    });
    const stale = await org.admin.put(`${API}/org/sso/providers/${org.providerId}`, edit);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "stale" });
    expect(await audited(org.orgId)).toEqual(["platform:sso:provider-added", "platform:sso:provider-updated"]);
  });

  it("refuses removing or editing away the only connection for a domain that requires single sign-on", async () => {
    const org = await ssoOrg(harness, { required: true });
    const admin = org.ssoAdmin ?? org.admin;
    const removed = await admin.delete(`${API}/org/sso/providers/${org.providerId}`);
    expect(removed.status).toBe(409);
    expect(await removed.json()).toMatchObject({ error: "lockout" });
    const [listed] = ((await (await admin.get(`${API}/org/sso/providers`)).json()) as Listed).items;
    const other = `other-${org.domain}`;
    await verifiedDomain(harness, admin, other);
    const editedAway = await admin.put(`${API}/org/sso/providers/${org.providerId}`, {
      domains: [other],
      base: listed?.base,
      kind: "oidc",
      config: { issuer: harness.oidc().issuer, clientId: "core-platform" },
    });
    expect(editedAway.status).toBe(409);
    expect(await editedAway.json()).toMatchObject({ error: "lockout" });
  });

  it("removes a connection, audited", async () => {
    const org = await ssoOrg(harness);
    expect((await org.admin.delete(`${API}/org/sso/providers/${org.providerId}`)).status).toBe(204);
    expect(await stored(org.providerId)).toBeUndefined();
    expect(await audited(org.orgId)).toEqual(["platform:sso:provider-added", "platform:sso:provider-removed"]);
  });

  it("tests a connection and reports each check", async () => {
    const org = await ssoOrg(harness);
    const tested = await org.admin.post(`${API}/org/sso/providers/${org.providerId}/test`);
    expect(tested.status).toBe(200);
    expect(await tested.json()).toEqual({
      ok: true,
      checks: [
        expect.objectContaining({ name: "discovery", ok: true }),
        expect.objectContaining({ name: "issuer", ok: true }),
        expect.objectContaining({ name: "keys", ok: true }),
      ],
    });
    const saml = await ssoOrg(harness, { protocol: "saml" });
    const samlTest = (await (await saml.admin.post(`${API}/org/sso/providers/${saml.providerId}/test`)).json()) as {
      checks: { name: string; ok: boolean }[];
    };
    expect(samlTest.checks.map((check) => [check.name, check.ok])).toEqual([
      ["metadata", true],
      ["certificate", true],
    ]);
  });
});
