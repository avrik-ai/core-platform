/**
 * Identity providers for the tests: an OIDC provider (`oauth2-mock-server`, on a free port, with claims the test
 * chooses), a SAML identity provider (`samlify`, with a key and certificate made by `openssl` for each run, so none is
 * committed), and fake DNS for domain verification. They run on localhost, which the console reaches only because the
 * tests list their origins in `trustedOrigins`, as an installation with an internal identity provider would.
 */
import { OAuth2Server } from "oauth2-mock-server";
import * as samlify from "samlify";
import { vi } from "vitest";

import type { ConsoleClient } from "./console.ts";
import { BASE_URL } from "./console.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type OidcProvider = {
  /** The issuer, such as http://localhost:41234. */
  issuer: string;
  origin: string;
  /** Claims the next ID token and user info carry. */
  claims: Record<string, unknown>;
  stop(): Promise<void>;
};

export async function startOidcProvider(): Promise<OidcProvider> {
  const server = new OAuth2Server();
  await server.issuer.keys.generate("RS256");
  await server.start(0, "localhost");
  const provider: OidcProvider = {
    issuer: String(server.issuer.url).replace(/\/$/, ""),
    origin: new URL(String(server.issuer.url)).origin,
    claims: {},
    stop: () => server.stop(),
  };
  server.service.on("beforeTokenSigning", (token) => Object.assign(token.payload, provider.claims));
  server.service.on("beforeUserinfo", (userInfo) => Object.assign(userInfo.body, provider.claims));
  return provider;
}

/** Signs in through an OIDC connection as `email`, following the redirects a browser would. */
export async function oidcSignIn(provider: OidcProvider, person: ConsoleClient, providerId: string, email: string) {
  provider.claims = { sub: `idp-${email}`, email, email_verified: true, name: "SSO Person" };
  const start = await person.post("/sign-in/sso", { providerId, callbackURL: "/", errorCallbackURL: "/sign-in" });
  const body = (await start.json()) as { url?: string; code?: string };
  if (!body.url) return { start, body, location: "" };
  const authorize = await fetch(body.url, { redirect: "manual" });
  const callback = authorize.headers.get("location") ?? "";
  const response = await person.get(callback);
  return { start, body, response, location: response.headers.get("location") ?? "" };
}

export const SAML_IDP_ENTITY = "https://idp.example.test/saml";
const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
const POST = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";

export type SamlProvider = {
  idp: ReturnType<typeof samlify.IdentityProvider>;
  /** The same provider and key, signing with RSA-SHA1: what a connection must refuse. */
  sha1: ReturnType<typeof samlify.IdentityProvider>;
  metadata: string;
  stop(): void;
};

/** A SAML identity provider with a key and certificate made now, valid for two days. */
export function startSamlProvider(): SamlProvider {
  samlify.setSchemaValidator({ validate: async () => "skipped" });
  // The key and certificate are read once, so their directory goes at once, even if a run stops early.
  const keys = mkdtempSync(join(tmpdir(), "core-platform-saml-"));
  let privateKey: string;
  let signingCert: string;
  try {
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test-idp"],
        ...["-keyout", join(keys, "key.pem"), "-out", join(keys, "cert.pem")],
      ],
      { stdio: "ignore" },
    );
    privateKey = readFileSync(join(keys, "key.pem"), "utf8");
    signingCert = readFileSync(join(keys, "cert.pem"), "utf8");
  } finally {
    rmSync(keys, { recursive: true, force: true });
  }
  const settings = {
    entityID: SAML_IDP_ENTITY,
    privateKey,
    signingCert,
    singleSignOnService: [{ Binding: REDIRECT, Location: "https://idp.example.test/sso" }],
    isAssertionEncrypted: false,
    wantAuthnRequestsSigned: false,
  };
  const idp = samlify.IdentityProvider(settings);
  const sha1 = samlify.IdentityProvider({
    ...settings,
    requestSignatureAlgorithm: "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
  });
  return {
    idp,
    sha1,
    metadata: idp.getMetadata(),
    stop: () => {
      // Nothing to stop: the provider answers in-process, and its key directory has gone already.
    },
  };
}

export type SamlSignInOptions = {
  /** Changes the signed response's XML, as an attacker would. */
  tamper?: (xml: string) => string;
  /** Signs the response as if at this time. */
  signAt?: Date;
  /** Addresses the response to another service provider. */
  audience?: string;
  /** Sends this earlier response instead of making one: a replay. */
  replay?: { SAMLResponse: string; RelayState: string };
  /** Stops before posting the response back, and returns it. */
  hold?: boolean;
};

/** Posts a SAML response to the console, as the identity provider's form would; `again` as the console's own page. */
export function postSamlResponse(
  person: ConsoleClient,
  providerId: string,
  form: { SAMLResponse: string; RelayState: string },
  options: { again?: boolean } = {},
) {
  return person.request(`/sso/saml2/sp/acs/${providerId}${options.again ? "?again=1" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://idp.example.test" },
    body: new URLSearchParams(form).toString(),
  });
}

/** Starts single sign-on, answers as the identity provider, and posts the response back as its form would. */
export async function samlSignIn(
  provider: SamlProvider,
  person: ConsoleClient,
  providerId: string,
  email: string,
  options: SamlSignInOptions = {},
) {
  let form = options.replay;
  if (!form) {
    const start = await person.post("/sign-in/sso", { providerId, callbackURL: "/", errorCallbackURL: "/sign-in" });
    const { url } = (await start.json()) as { url: string };
    const query = Object.fromEntries(new URL(url).searchParams);
    const metadata = await (await person.get(`/sso/saml2/sp/metadata?providerId=${providerId}`)).text();
    // samlify takes the entity id from metadata when given both, so another service provider is built without it.
    const sp = options.audience
      ? samlify.ServiceProvider({
          entityID: options.audience,
          assertionConsumerService: [
            { Binding: POST, Location: `${BASE_URL}/api/auth/sso/saml2/sp/acs/${providerId}` },
          ],
        })
      : samlify.ServiceProvider({ metadata });
    const { extract } = await provider.idp.parseLoginRequest(sp, "redirect", { query });
    if (options.signAt) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(options.signAt);
    }
    let context: string;
    try {
      ({ context } = (await provider.idp.createLoginResponse(sp, { extract }, "post", { email })) as {
        context: string;
      });
    } finally {
      if (options.signAt) vi.useRealTimers();
    }
    if (options.tamper) {
      context = Buffer.from(options.tamper(Buffer.from(context, "base64").toString("utf8"))).toString("base64");
    }
    form = { SAMLResponse: context, RelayState: query.RelayState ?? "" };
  }
  if (options.hold) return { response: null, form, location: "" };
  const response = await postSamlResponse(person, providerId, form);
  return { response, form, location: response.headers.get("location") ?? "" };
}

/** DNS for the tests: the TXT records they publish. */
export function fakeDns() {
  const records = new Map<string, string[]>();
  return {
    records,
    publish(name: string, value: string) {
      records.set(name, [...(records.get(name) ?? []), value]);
    },
    resolveTxt: async (name: string) => (records.get(name) ?? []).map((value) => [value]),
  };
}
