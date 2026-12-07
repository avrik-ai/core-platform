// @vitest-environment node
/**
 * The connection test: OIDC checks discovery, issuer and keys; SAML checks metadata and its
 * signing certificate. Requests go only to public https addresses unless trusted, follow no redirects, stop after 5
 * seconds and 1 MiB, and say why they failed. The identity provider's documents come from `msw`.
 */
import { delay, HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { browserAddressProblem, resolveOutboundHostsWith } from "../../../src/server/auth/outbound.ts";
import { testConnectionSettings } from "../../../src/server/identity/sso/connection-test.ts";
import { startSamlProvider } from "../../db/identity/identity-providers.ts";

const ISSUER = "https://idp.example.test";
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const document = (overrides: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
  ...overrides,
});

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
  // idp.example.test resolves to a public address, as a real identity provider's name would.
  resolveOutboundHostsWith(async (host) => (host === "idp.example.test" ? ["93.184.216.34"] : ["10.0.0.5"]));
});
afterEach(() => server.resetHandlers());
afterAll(() => {
  server.close();
  resolveOutboundHostsWith(null);
});

const oidc = (discoveryEndpoint = DISCOVERY, issuer = ISSUER) =>
  testConnectionSettings({ protocol: "oidc", issuer, discoveryEndpoint });
const byName = (checks: { name: string; ok: boolean; message: string }[]) =>
  Object.fromEntries(checks.map((check) => [check.name, check]));

describe("testing an OIDC connection", () => {
  it("passes discovery, issuer and keys", async () => {
    server.use(
      http.get(DISCOVERY, () => HttpResponse.json(document())),
      http.get(`${ISSUER}/jwks`, () => HttpResponse.json({ keys: [{ kty: "RSA", kid: "1" }] })),
    );
    expect((await oidc()).map((check) => [check.name, check.ok])).toEqual([
      ["discovery", true],
      ["issuer", true],
      ["keys", true],
    ]);
  });

  it("fails the issuer check when the document names another issuer, and keys when the set is empty", async () => {
    server.use(
      http.get(DISCOVERY, () => HttpResponse.json(document({ issuer: "https://elsewhere.example.test" }))),
      http.get(`${ISSUER}/jwks`, () => HttpResponse.json({ keys: [] })),
    );
    const checks = byName(await oidc());
    expect(checks.issuer).toMatchObject({ ok: false });
    expect(checks.issuer?.message).toContain("https://elsewhere.example.test");
    expect(checks.keys).toMatchObject({ ok: false, message: "The identity provider's key set is empty." });
  });

  it("says an unreachable provider couldn't be reached", async () => {
    server.use(http.get(DISCOVERY, () => HttpResponse.error()));
    const [discovery] = await oidc();
    expect(discovery).toMatchObject({ name: "discovery", ok: false });
    expect(discovery?.message).toContain("couldn't be reached");
  });

  it("gives up after 5 seconds", async () => {
    server.use(
      http.get(DISCOVERY, async () => {
        await delay(7000);
        return HttpResponse.json(document());
      }),
    );
    const started = Date.now();
    const [discovery] = await oidc();
    expect(Date.now() - started).toBeLessThan(6500);
    expect(discovery?.message).toContain("no answer within 5 seconds");
  }, 15_000);

  it("refuses an answer over 1 MiB", async () => {
    server.use(http.get(DISCOVERY, () => HttpResponse.text(`{"pad":"${"x".repeat(1_100_000)}"}`)));
    const [discovery] = await oidc();
    expect(discovery?.message).toContain("over 1 MB");
  });

  it("follows no redirects", async () => {
    server.use(http.get(DISCOVERY, () => HttpResponse.redirect(`${ISSUER}/moved`, 302)));
    const [discovery] = await oidc();
    expect(discovery).toMatchObject({ ok: false });
  });

  it.each([
    ["plain http", "http://idp.example.test/.well-known/openid-configuration", "must use https"],
    ["a private address", "https://10.0.0.1/.well-known/openid-configuration", "isn't a public address"],
    ["localhost", "https://localhost/.well-known/openid-configuration", "isn't a public address"],
    [
      "a name for a private address",
      "https://internal.example.test/.well-known/openid-configuration",
      "isn't a public address",
    ],
  ])("refuses %s", async (_name, url, reason) => {
    const [discovery] = await oidc(url);
    expect(discovery).toMatchObject({ ok: false });
    expect(discovery?.message).toContain(reason);
  });

  it("reaches a trusted origin over plain http", async () => {
    server.use(
      http.get("http://localhost:4999/.well-known/openid-configuration", () =>
        HttpResponse.json(document({ issuer: "http://localhost:4999", jwks_uri: "http://localhost:4999/jwks" })),
      ),
      http.get("http://localhost:4999/jwks", () => HttpResponse.json({ keys: [{ kty: "RSA" }] })),
    );
    const checks = await testConnectionSettings(
      {
        protocol: "oidc",
        issuer: "http://localhost:4999",
        discoveryEndpoint: "http://localhost:4999/.well-known/openid-configuration",
      },
      new Date(),
      ["http://localhost:4999"],
    );
    expect(checks.every((check) => check.ok)).toBe(true);
  });
});

describe("testing a SAML connection", () => {
  const saml = startSamlProvider();
  afterAll(() => saml.stop());

  it("passes metadata and a certificate that's still valid", async () => {
    const checks = await testConnectionSettings({ protocol: "saml", metadata: saml.metadata });
    expect(checks.map((check) => [check.name, check.ok])).toEqual([
      ["metadata", true],
      ["certificate", true],
    ]);
  });

  it("fails an expired certificate", async () => {
    const later = new Date(Date.now() + 10 * 86_400_000);
    const checks = byName(await testConnectionSettings({ protocol: "saml", metadata: saml.metadata }, later));
    expect(checks.certificate).toMatchObject({ ok: false });
    expect(checks.certificate?.message).toContain("expired");
  });

  // People's browsers are sent to these locations, so one that isn't a web address would run on the console's site.
  it("fails metadata with a location that isn't an https address, however it's quoted or encoded", async () => {
    const location = 'Location="https://idp.example.test/sso"';
    expect(saml.metadata).toContain(location);
    for (const bad of [
      'Location="javascript:alert(document.cookie)//"',
      "Location='javascript:alert(1)//'",
      'Location = "data:text/html,x"',
      'Location="&#x6A;avascript:alert(1)"',
      'Location="http://idp.example.test/sso"',
    ]) {
      // As the only location, and as a second one beside a good one.
      for (const metadata of [
        saml.metadata.replace(location, bad),
        saml.metadata.replace("</", `<SingleLogoutService ${bad}/></`),
      ]) {
        const [check] = await testConnectionSettings({ protocol: "saml", metadata });
        expect(check, bad).toMatchObject({ name: "metadata", ok: false });
      }
    }
    const [local] = await testConnectionSettings({
      protocol: "saml",
      metadata: saml.metadata.replace(location, 'Location="http://localhost:3199/sso"'),
    });
    expect(local).toMatchObject({ name: "metadata", ok: true });
  });

  it("fails metadata without a sign-in address, or without a certificate", async () => {
    const [metadata] = await testConnectionSettings({ protocol: "saml", metadata: "<EntityDescriptor/>" });
    expect(metadata).toMatchObject({ name: "metadata", ok: false });
    const noCertificate = saml.metadata.replace(/<(\w+:)?KeyDescriptor[\s\S]*?<\/(\w+:)?KeyDescriptor>/g, "");
    const checks = byName(await testConnectionSettings({ protocol: "saml", metadata: noCertificate }));
    expect(checks.certificate).toMatchObject({ ok: false, message: "The metadata has no signing certificate." });
  });
});

// The OIDC sign-in address from a discovery document goes through this check too (connections.ts).
describe("an address people's browsers are sent to", () => {
  it("is https, or http on this machine or a trusted origin, and nothing else", () => {
    for (const fine of [
      "https://idp.example.test/authorize",
      "https://10.0.0.5/sso",
      "http://localhost:3198/authorize",
    ]) {
      expect(browserAddressProblem(fine), fine).toBeNull();
    }
    expect(browserAddressProblem("http://idp.internal/authorize", ["http://idp.internal"])).toBeNull();
    for (const bad of [
      "javascript:alert(document.cookie)//",
      "JAVASCRIPT:alert(1)",
      "data:text/html,x",
      "http://idp.example.test/authorize",
      "idp.example.test/authorize",
      "",
    ]) {
      expect(browserAddressProblem(bad), bad).not.toBeNull();
    }
    // An origin that isn't a web origin never makes another one trusted.
    expect(browserAddressProblem("javascript:alert(1)", ["javascript:void(0)"])).not.toBeNull();
  });
});
