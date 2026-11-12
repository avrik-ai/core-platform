/**
 * The security screens' server functions (feature 007, task T067, contracts/http.md): domains and Org tenant with
 * platform:org:manage, connections, the single sign-on requirement and SCIM with platform:sso:manage, every lockout
 * refusal, and the audit records, against a real database. msw serves the identity provider's documents.
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { resolveOutboundHostsWith } from "../../../src/server/auth/outbound.ts";
import { verifyScimToken } from "../../../src/server/auth/scim.ts";
import { createAccess } from "../../../src/server/authz/access.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { addDomain, listOrgDomains, removeDomain, verifyDomain } from "../../../src/server/security/domains.ts";
import { createScimConnection, listScimConnections, revokeScimConnection } from "../../../src/server/security/scim.ts";
import {
  addSsoConnection,
  listSsoConnections,
  removeSsoConnection,
  setDomainSsoRequired,
  updateSsoConnection,
} from "../../../src/server/security/sso.ts";
import { orgTenant } from "../../../src/server/security/tenant.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  type TestDirectory,
  worlds,
} from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const ISSUER = "https://idp.example.com";
let issuerUp = true;
const server = setupServer(
  http.get(`${ISSUER}/.well-known/openid-configuration`, () =>
    issuerUp
      ? HttpResponse.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
        })
      : new HttpResponse(null, { status: 503 }),
  ),
  http.get(`${ISSUER}/jwks`, () => HttpResponse.json({ keys: [{ kty: "RSA", kid: "1" }] })),
);

async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
}

const oidc = { issuer: ISSUER, clientId: "client", clientSecret: "secret" };

describe("security server functions", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    server.listen();
    // The mocked identity provider's name: a public address, as outbound requests require.
    resolveOutboundHostsWith(async () => ["93.184.216.34"]);
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });
  afterAll(() => {
    server.close();
    resolveOutboundHostsWith(null);
  });

  async function org(role = "platform:org-admin") {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole(role), user: user.id });
    return { org, user, access: accessFor(setup, user, org.id) };
  }

  /** An org with `domain` verified through the test DNS hook. */
  async function verified(access: ReturnType<typeof accessFor>, domain: string) {
    const added = await addDomain(access, { domain });
    await verifyDomain(access, { domain }, { resolveTxt: async () => [[added.record.value]] });
  }

  const uniqueDomain = () => `d${Math.random().toString(36).slice(2, 9)}.example.test`;

  it("is not found without the action: a Security Admin on domains and tenant, a User Admin on single sign-on", async () => {
    const security = await org("platform:security-admin");
    expect(await code(listOrgDomains(security.access))).toBe("not-found");
    expect(await code(orgTenant(security.access))).toBe("not-found");
    const users = await org("platform:user-admin");
    expect(await code(listSsoConnections(users.access))).toBe("not-found");
    expect(await code(listScimConnections(users.access))).toBe("not-found");
  });

  it("adds a domain with its DNS record, verifies it through the record, and refuses another org's domain", async () => {
    const { access } = await org();
    const domain = uniqueDomain();
    const added = await addDomain(access, { domain });
    expect(added).toMatchObject({
      domain,
      verifiedAt: null,
      record: { name: `_core-platform-verification.${domain}` },
    });
    expect(await code(verifyDomain(access, { domain }, { resolveTxt: async () => [] }))).toBe("invalid");
    const done = await verifyDomain(access, { domain }, { resolveTxt: async () => [[added.record.value]] });
    expect(done.verifiedAt).not.toBeNull();
    const other = await org();
    expect(await code(addDomain(other.access, { domain }))).toBe("taken");
  });

  it("refuses connections for unverified domains, and keeps the secret when an update omits it", async () => {
    const { org: o, access } = await org("platform:org-owner");
    const domain = uniqueDomain();
    await addDomain(access, { domain });
    expect(
      await code(addSsoConnection(access, { id: `idp-${Date.now()}`, domains: [domain], kind: "oidc", config: oidc })),
    ).toBe("invalid");
    await verifyDomain(
      access,
      { domain },
      { resolveTxt: async () => [[(await listOrgDomains(access))[0]?.record.value ?? ""]] },
    );
    const id = `idp-${Date.now()}`;
    const [connection] = await addSsoConnection(access, { id, domains: [domain], kind: "oidc", config: oidc });
    expect(connection).toMatchObject({ id, protocol: "oidc", clientId: "client", domains: [domain] });
    expect(JSON.stringify(connection)).not.toContain("secret");

    const [updated] = await updateSsoConnection(access, {
      id,
      domains: [domain],
      kind: "oidc",
      config: { issuer: ISSUER, clientId: "client-2" },
      base: connection?.base ?? "",
    });
    expect(updated?.clientId).toBe("client-2");
    const [row] = await database().query<{ oidc_config: string }>(
      "select oidc_config from core_platform.sso_providers where provider_id = $1",
      [id],
    );
    expect(JSON.parse(row?.oidc_config ?? "{}").clientSecret).toBe("secret");
    expect(
      await code(
        updateSsoConnection(access, {
          id,
          domains: [domain],
          kind: "oidc",
          config: oidc,
          base: connection?.base ?? "",
        }),
      ),
    ).toBe("stale");
    expect(await auditActions(database, o.id)).toEqual(
      expect.arrayContaining(["platform:sso:provider-added", "platform:sso:provider-updated"]),
    );
  });

  it("requires single sign-on only after the connection passes its test, and refuses lockouts", async () => {
    const { org: o, access } = await org("platform:org-owner");
    const domain = uniqueDomain();
    expect(await code(setDomainSsoRequired(access, { domain, required: true }))).toBe("not-found");
    await verified(access, domain);
    expect(await code(setDomainSsoRequired(access, { domain, required: true }))).toBe("invalid");
    const id = `idp-${Date.now()}`;
    await addSsoConnection(access, { id, domains: [domain], kind: "oidc", config: oidc });

    // Signed in with a password, the admin would lock themselves out (feature 003 then requires SSO for every member).
    expect(await code(setDomainSsoRequired(access, { domain, required: true }))).toBe("lockout");
    const viaSso = createAccess(authzInternalsOf(setup.authz), { ...access.identity, ssoProviderId: id }, {});
    issuerUp = false;
    expect(await code(setDomainSsoRequired(viaSso, { domain, required: true }))).toBe("invalid");
    issuerUp = true;
    await setDomainSsoRequired(viaSso, { domain, required: true });
    expect((await listOrgDomains(access)).find((row) => row.domain === domain)?.ssoRequired).toBe(true);

    expect(await code(removeDomain(access, { domain }))).toBe("lockout");
    expect(await code(removeSsoConnection(access, { id }))).toBe("lockout");
    // Taking the domain off its only connection would lock its members out just as removing the connection would.
    const [current] = await listSsoConnections(access);
    expect(
      await code(
        updateSsoConnection(access, { id, domains: [], kind: "oidc", config: oidc, base: current?.base ?? "" }),
      ),
    ).toBe("lockout");

    await setDomainSsoRequired(access, { domain, required: false });
    expect(await code(removeDomain(access, { domain }))).toBe("invalid");
    await removeSsoConnection(access, { id });
    await removeDomain(access, { domain });
    expect(await auditActions(database, o.id)).toEqual(
      expect.arrayContaining([
        "platform:sso:domain-added",
        "platform:sso:domain-verified",
        "platform:sso:required-changed",
        "platform:sso:provider-removed",
        "platform:sso:domain-removed",
      ]),
    );
    const [actor] = await database().query<{ actor_type: string; source: string }>(
      "select actor_type, source from core_platform.audit_log where org_id = $1 and action = 'platform:sso:domain-added'",
      [o.id],
    );
    expect(actor).toMatchObject({ actor_type: "user", source: "auth" });
  });

  it("creates a SCIM token shown once, lists it with its last use, and revokes it", async () => {
    const { org: o, access } = await org("platform:security-admin");
    // SCIM manages only people in the org's verified domains, so a token needs one first.
    await expect(createScimConnection(access, { name: "Okta" })).rejects.toMatchObject({ code: "invalid" });
    await database().query(
      "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, $2, 'token-security-scim', now())",
      [o.id, `scim-${String(o.id).slice(-12)}.example.com`],
    );
    const created = await createScimConnection(access, { name: "Okta" });
    expect(created.token).toMatch(/^scim_/);
    expect(created.baseUrl).toMatch(/\/api\/core-platform\/v1\/scim\/v2$/);
    expect(await verifyScimToken(database().db as never, created.token)).toBeTruthy();
    const [listed] = await listScimConnections(access);
    expect(listed).toMatchObject({ id: created.id, name: "Okta", revokedAt: null });
    expect(JSON.stringify(listed)).not.toContain(created.token);
    await revokeScimConnection(access, { id: created.id });
    expect((await listScimConnections(access))[0]?.revokedAt).not.toBeNull();
    expect(await auditActions(database, o.id)).toEqual(
      expect.arrayContaining(["platform:scim:token-created", "platform:scim:token-revoked"]),
    );
  });

  it("shows the tenant's details and Org Owners", async () => {
    const { org: o, user, access } = await org("platform:org-owner");
    const tenant = await orgTenant(access);
    expect(tenant).toMatchObject({ id: o.id, slug: o.slug, edition: "oss" });
    expect(tenant.owners.map((owner) => owner.userId)).toEqual([user.id]);
    expect(await make.org()).toBeTruthy();
  });
});
