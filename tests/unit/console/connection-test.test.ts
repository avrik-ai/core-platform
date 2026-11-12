// @vitest-environment node
/**
 * Testing a single sign-on connection (feature 007, task T066, research R15): OIDC discovery, issuer and keys, and SAML
 * metadata and certificate, each with a plain-language message. msw serves the identity provider's documents.
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveOutboundHostsWith } from "../../../src/server/auth/outbound";
import { testConnectionSettings } from "../../../src/server/security/connection-test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ISSUER = "https://idp.example.com";
const server = setupServer(
  http.get(`${ISSUER}/.well-known/openid-configuration`, () =>
    HttpResponse.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks` }),
  ),
  http.get(`${ISSUER}/jwks`, () => HttpResponse.json({ keys: [{ kty: "RSA", kid: "1" }] })),
  http.get("https://wrong.example.com/.well-known/openid-configuration", () =>
    HttpResponse.json({ issuer: "https://someone-else.example.com", jwks_uri: "https://wrong.example.com/jwks" }),
  ),
  http.get("https://wrong.example.com/jwks", () => HttpResponse.json({ keys: [] })),
  http.get("https://down.example.com/.well-known/openid-configuration", () => new HttpResponse(null, { status: 503 })),
);

let certificate = "";
beforeAll(() => {
  server.listen();
  // The mocked identity providers' names: public addresses, as outbound requests require.
  resolveOutboundHostsWith(async () => ["93.184.216.34"]);
  const folder = mkdtempSync(join(tmpdir(), "sso-test-"));
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "30",
    "-subj",
    "/CN=idp.example.com",
    "-keyout",
    join(folder, "key.pem"),
    "-out",
    join(folder, "cert.pem"),
  ]);
  certificate = readFileSync(join(folder, "cert.pem"), "utf8").replace(/-----[^-]+-----|\s/g, "");
  rmSync(folder, { recursive: true, force: true });
});
afterAll(() => {
  server.close();
  resolveOutboundHostsWith(null);
});

const metadata = (
  cert: string,
) => `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.example.com/saml">
  <IDPSSODescriptor><KeyDescriptor><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data>
  <ds:X509Certificate>${cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></KeyDescriptor>
  <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.com/sso"/>
  </IDPSSODescriptor></EntityDescriptor>`;

describe("OIDC connection tests", () => {
  it("passes discovery, issuer and keys", async () => {
    const checks = await testConnectionSettings({
      protocol: "oidc",
      issuer: ISSUER,
      discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
    });
    expect(checks.map((check) => [check.name, check.ok])).toEqual([
      ["discovery", true],
      ["issuer", true],
      ["keys", true],
    ]);
  });

  it("explains a wrong issuer and an empty key set", async () => {
    const checks = await testConnectionSettings({
      protocol: "oidc",
      issuer: "https://wrong.example.com",
      discoveryEndpoint: "https://wrong.example.com/.well-known/openid-configuration",
    });
    expect(checks.filter((check) => !check.ok).map((check) => check.name)).toEqual(["issuer", "keys"]);
    expect(checks.find((check) => check.name === "issuer")?.message).toMatch(/someone-else/);
  });

  it("explains an identity provider that can't be reached", async () => {
    const [check] = await testConnectionSettings({
      protocol: "oidc",
      issuer: "https://down.example.com",
      discoveryEndpoint: "https://down.example.com/.well-known/openid-configuration",
    });
    expect(check).toMatchObject({ name: "discovery", ok: false });
    expect(check?.message).toMatch(/503/);
  });
});

describe("SAML connection tests", () => {
  it("passes metadata with a current certificate", async () => {
    const checks = await testConnectionSettings({ protocol: "saml", metadata: metadata(certificate) });
    expect(checks.every((check) => check.ok)).toBe(true);
  });

  it("reports an expired certificate", async () => {
    const checks = await testConnectionSettings(
      { protocol: "saml", metadata: metadata(certificate) },
      new Date(Date.now() + 365 * 86_400_000),
    );
    expect(checks.find((check) => check.name === "certificate")).toMatchObject({ ok: false });
  });

  it("reports metadata without a sign-in address, and without a certificate", async () => {
    expect((await testConnectionSettings({ protocol: "saml", metadata: "<EntityDescriptor/>" }))[0]).toMatchObject({
      name: "metadata",
      ok: false,
    });
    const noCertificate = metadata("").replace(/<ds:X509Certificate>\s*<\/ds:X509Certificate>/, "");
    expect((await testConnectionSettings({ protocol: "saml", metadata: noCertificate })).at(-1)).toMatchObject({
      name: "certificate",
      ok: false,
    });
  });
});
