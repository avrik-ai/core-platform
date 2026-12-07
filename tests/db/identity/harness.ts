/**
 * Single sign-on fixtures for the database tests: a console with both test identity providers trusted and fake DNS, and
 * orgs set up through the routes, as an Org Admin would set them up.
 */
import { afterAll, beforeAll } from "vitest";

import type { IdentityProvidersOptions } from "../../../src/identity/index.ts";
import type { TestDatabase } from "../helpers.ts";
import { browser, type ConsoleClient, createTestConsole, fixtures, type TestConsole } from "./console.ts";
import {
  fakeDns,
  type OidcProvider,
  oidcSignIn,
  type SamlProvider,
  startOidcProvider,
  startSamlProvider,
} from "./identity-providers.ts";

export const API = "/api/core-platform/v1";

export type SsoHarness = {
  setup: () => TestConsole;
  oidc: () => OidcProvider;
  saml: () => SamlProvider;
  dns: ReturnType<typeof fakeDns>;
};

/** Starts the identity providers and a console that trusts them, for one test file. */
export function ssoHarness(database: () => TestDatabase, options: IdentityProvidersOptions = {}): SsoHarness {
  const dns = fakeDns();
  let setup: TestConsole | undefined;
  let oidc: OidcProvider | undefined;
  let saml: SamlProvider | undefined;
  beforeAll(async () => {
    oidc = await startOidcProvider();
    saml = startSamlProvider();
    setup = await createTestConsole(database(), {
      ...options,
      trustedOrigins: [oidc.origin],
      resolveTxt: dns.resolveTxt,
    });
    await setup.cp.start();
  });
  afterAll(async () => {
    await oidc?.stop();
    saml?.stop();
  });
  const need = <T>(value: T | undefined, what: string) => {
    if (!value) throw new Error(`${what} hasn't started`);
    return value;
  };
  return {
    setup: () => need(setup, "The console"),
    oidc: () => need(oidc, "The OIDC provider"),
    saml: () => need(saml, "The SAML provider"),
    dns,
  };
}

let counter = 0;

export type SsoOrg = {
  orgId: string;
  slug: string;
  domain: string;
  providerId: string;
  /** An Org Admin signed in with a password. */
  admin: ConsoleClient;
};

/** Adds a domain as `admin`, publishes its record and verifies it. */
export async function verifiedDomain(harness: SsoHarness, admin: ConsoleClient, domain: string) {
  const added = await admin.post(`${API}/org/domains`, { domain });
  if (added.status !== 201) throw new Error(`Adding ${domain} returned ${added.status}: ${await added.text()}`);
  const { record } = (await added.json()) as { record: { name: string; value: string } };
  harness.dns.publish(record.name, record.value);
  const verified = await admin.post(`${API}/org/domains/${domain}/verify`);
  if (verified.status !== 200) throw new Error(`Verifying ${domain} returned ${verified.status}`);
  return record;
}

/** The body that adds an OIDC connection to the test provider, or a SAML one from its metadata. */
export function connectionBody(harness: SsoHarness, protocol: "oidc" | "saml", id: string, domains: string[]) {
  return protocol === "oidc"
    ? {
        id,
        domains,
        kind: "oidc",
        config: { issuer: harness.oidc().issuer, clientId: "core-platform", clientSecret: "client-secret-value" },
      }
    : { id, domains, kind: "saml", config: { metadata: harness.saml().metadata } };
}

/**
 * An org with a verified domain and a connection for it, added by an Org Admin who signed in with a
 * password. With `required`, a second Org Admin signs in through the connection and requires single sign-on.
 */
export async function ssoOrg(
  harness: SsoHarness,
  options: { protocol?: "oidc" | "saml"; required?: boolean; license?: boolean } = {},
): Promise<SsoOrg & { ssoAdmin?: ConsoleClient }> {
  const protocol = options.protocol ?? "oidc";
  const setup = harness.setup();
  const make = fixtures(setup);
  counter++;
  const org = await make.org();
  if (options.license) await make.license(org.id);
  const { person: admin } = await make.person(org.id, "platform:org-admin");
  const domain = `sso${counter}-${org.id.slice(-8)}.example.com`;
  const providerId = `${protocol}-${counter}-${org.id.slice(-6)}`;
  await verifiedDomain(harness, admin, domain);
  const added = await admin.post(`${API}/org/sso/providers`, connectionBody(harness, protocol, providerId, [domain]));
  if (added.status !== 201) throw new Error(`Adding ${providerId} returned ${added.status}: ${await added.text()}`);
  const result = { orgId: org.id, slug: org.slug, domain, providerId, admin };
  if (!options.required) return result;
  if (protocol !== "oidc") throw new Error("ssoOrg requires single sign-on through OIDC connections only");
  const ssoAdmin = await ssoMember(harness, result, `owner@${domain}`, "platform:org-admin");
  const required = await ssoAdmin.put(`${API}/org/domains/${domain}/sso-required`, { required: true });
  if (required.status !== 204) throw new Error(`Requiring SSO returned ${required.status}: ${await required.text()}`);
  return { ...result, ssoAdmin };
}

/** Someone who signed in through the org's OIDC connection, holding `role` in it. */
export async function ssoMember(harness: SsoHarness, org: SsoOrg, email: string, role: string | null = null) {
  const setup = harness.setup();
  const person = browser(setup.cp);
  const { location } = await oidcSignIn(harness.oidc(), person, org.providerId, email);
  if (location.includes("error")) throw new Error(`Signing ${email} in through ${org.providerId} failed: ${location}`);
  if (role) {
    const [user] = await setup.database.query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    if (!user) throw new Error(`No account for ${email}`);
    await fixtures(setup).assign(org.orgId, user.id, role);
  }
  return person;
}

/** The session the person's cookies hold, as Better Auth reads it. */
export async function sessionOf(person: ConsoleClient) {
  const response = await person.get("/get-session");
  const body = (await response.json().catch(() => null)) as {
    session?: { ssoProviderId?: string | null; activeOrgId?: string | null };
    user?: { email: string; emailVerified: boolean };
  } | null;
  return body?.session ? body : null;
}
