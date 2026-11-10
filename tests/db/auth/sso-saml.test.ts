/**
 * US6: SAML 2.0 sign-in (FR-015), with samlify signing responses as the identity provider. The IdP's key and
 * certificate are generated for each run, so none is committed.
 */
import * as samlify from "samlify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type AdminContext, addOrgDomain, addSsoProvider, verifyOrgDomain } from "../../../src/server/auth/admin.ts";
import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth, withClock } from "./helpers.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IDP_ENTITY = "https://idp.example.test/saml";
const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";

describe("SAML sign-in", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const keys = mkdtempSync(join(tmpdir(), "saml-idp-"));
  let idp: ReturnType<typeof samlify.IdentityProvider>;

  beforeAll(() => {
    samlify.setSchemaValidator({ validate: async () => "skipped" });
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=test-idp",
        "-keyout",
        join(keys, "key.pem"),
        "-out",
        join(keys, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    idp = samlify.IdentityProvider({
      entityID: IDP_ENTITY,
      privateKey: readFileSync(join(keys, "key.pem"), "utf8"),
      signingCert: readFileSync(join(keys, "cert.pem"), "utf8"),
      singleSignOnService: [{ Binding: REDIRECT, Location: "https://idp.example.test/sso" }],
      isAssertionEncrypted: false,
      wantAuthnRequestsSigned: false,
    });
  });
  afterAll(() => rmSync(keys, { recursive: true, force: true }));

  const dns = new Map<string, string>();
  const admin = (setup: TestAuth): AdminContext => ({
    db: internalsOf(setup.auth).environment.db,
    baseURL: BASE_URL,
    resolveTxt: async (name) => (dns.has(name) ? [[dns.get(name) ?? ""]] : []),
  });

  let counter = 0;
  async function samlOrg(setup: TestAuth) {
    counter++;
    const org = await make.org();
    const domain = `saml${counter}-${String(org.id).slice(-8)}.example.com`;
    const providerId = `saml-${counter}-${String(org.id).slice(-6)}`;
    const record = await addOrgDomain(admin(setup), { orgId: String(org.id), domain });
    dns.set(record.txtName, record.txtValue);
    await verifyOrgDomain(admin(setup), { orgId: String(org.id), domain });
    await addSsoProvider(admin(setup), {
      orgId: String(org.id),
      providerId,
      domains: [domain],
      saml: { metadata: idp.getMetadata() },
    });
    return { org, domain, providerId };
  }

  /** Starts SSO, answers as the IdP, and posts the response back as the IdP's form would. */
  async function samlSignIn(
    setup: TestAuth,
    providerId: string,
    email: string,
    options: { tamper?: (xml: string) => string; signAt?: Date; audience?: string } = {},
  ) {
    const person = browser(setup.auth);
    const start = await person.post("/sign-in/sso", { providerId, callbackURL: "/", errorCallbackURL: "/sign-in" });
    const { url } = (await start.json()) as { url: string };
    const query = Object.fromEntries(new URL(url).searchParams);
    const metadata = await (await person.get(`/sso/saml2/sp/metadata?providerId=${providerId}`)).text();
    // samlify takes the entity id from metadata when given both, so another service provider is built without it.
    const sp = options.audience
      ? samlify.ServiceProvider({
          entityID: options.audience,
          assertionConsumerService: [
            {
              Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
              Location: `${BASE_URL}/api/auth/sso/saml2/sp/acs/${providerId}`,
            },
          ],
        })
      : samlify.ServiceProvider({ metadata });
    const { extract } = await idp.parseLoginRequest(sp, "redirect", { query });
    const clock = options.signAt ? withClock(options.signAt) : undefined;
    let context: string;
    try {
      ({ context } = (await idp.createLoginResponse(sp, { extract }, "post", { email })) as { context: string });
    } finally {
      clock?.restore();
    }
    if (options.tamper)
      context = Buffer.from(options.tamper(Buffer.from(context, "base64").toString("utf8"))).toString("base64");
    const response = await person.request(`/sso/saml2/sp/acs/${providerId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://idp.example.test" },
      body: new URLSearchParams({ SAMLResponse: context, RelayState: query.RelayState ?? "" }).toString(),
    });
    return { person, response, location: response.headers.get("location") ?? "" };
  }

  it("signs in with a signed response, creating the account and membership", async () => {
    const setup = createTestAuth(database());
    const { org, domain, providerId } = await samlOrg(setup);
    const { person, location } = await samlSignIn(setup, providerId, `saml@${domain}`);
    expect(location).not.toContain("error");
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toMatchObject({
      principal: { email: `saml@${domain}` },
      orgId: org.id,
      ssoProviderId: providerId,
    });
  });

  it("refuses a tampered response", async () => {
    const setup = createTestAuth(database());
    const { domain, providerId } = await samlOrg(setup);
    const { person } = await samlSignIn(setup, providerId, `real@${domain}`, {
      tamper: (xml) => xml.replaceAll(`real@${domain}`, `fake@${domain}`),
    });
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
    expect(await database().query("select 1 from core_platform.users where email = $1", [`fake@${domain}`])).toEqual(
      [],
    );
  });

  it("refuses an expired response", async () => {
    const setup = createTestAuth(database());
    const { domain, providerId } = await samlOrg(setup);
    const { person } = await samlSignIn(setup, providerId, `late@${domain}`, {
      signAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
  });

  it("refuses a response meant for another service provider", async () => {
    const setup = createTestAuth(database());
    const { domain, providerId } = await samlOrg(setup);
    const { person } = await samlSignIn(setup, providerId, `elsewhere@${domain}`, {
      audience: "https://other-sp.example.test",
    });
    expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
  });
});
