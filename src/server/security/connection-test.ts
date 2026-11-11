/**
 * Testing a single sign-on connection (feature 007, research R15): what can be checked without a person signing in at
 * the identity provider. Nothing is stored; requiring single sign-on runs the same test in the same request.
 */
import "server-only";

import { readSamlMetadata } from "../auth/admin";
import { X509Certificate } from "node:crypto";

export type ConnectionCheck = { name: string; ok: boolean; message: string };

export type ConnectionSettings =
  | { protocol: "oidc"; issuer: string; discoveryEndpoint: string }
  | { protocol: "saml"; metadata: string };

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

async function checkOidc(settings: { issuer: string; discoveryEndpoint: string }): Promise<ConnectionCheck[]> {
  const checks: ConnectionCheck[] = [];
  let document: Record<string, unknown>;
  try {
    document = await fetchJson(settings.discoveryEndpoint);
    checks.push({ name: "discovery", ok: true, message: "The discovery document was found." });
  } catch (error) {
    checks.push({
      name: "discovery",
      ok: false,
      message: `The discovery document at ${settings.discoveryEndpoint} couldn't be read (${(error as Error).message}).`,
    });
    return checks;
  }
  const issuer = String(document.issuer ?? "").replace(/\/$/, "");
  checks.push(
    issuer === settings.issuer.replace(/\/$/, "")
      ? { name: "issuer", ok: true, message: "The issuer matches." }
      : {
          name: "issuer",
          ok: false,
          message: `The identity provider says its issuer is ${issuer || "missing"}, not ${settings.issuer}.`,
        },
  );
  const jwks = typeof document.jwks_uri === "string" ? document.jwks_uri : null;
  if (!jwks) {
    checks.push({ name: "keys", ok: false, message: "The discovery document has no key set (jwks_uri)." });
    return checks;
  }
  try {
    const keys = (await fetchJson(jwks)).keys;
    checks.push(
      Array.isArray(keys) && keys.length > 0
        ? { name: "keys", ok: true, message: "The identity provider publishes its signing keys." }
        : { name: "keys", ok: false, message: "The identity provider's key set is empty." },
    );
  } catch (error) {
    checks.push({ name: "keys", ok: false, message: `The key set couldn't be read (${(error as Error).message}).` });
  }
  return checks;
}

function checkSaml(metadata: string, now: Date): ConnectionCheck[] {
  const checks: ConnectionCheck[] = [];
  try {
    const { entityId, ssoUrl } = readSamlMetadata(metadata);
    checks.push({
      name: "metadata",
      ok: true,
      message: `The metadata names ${entityId} and its sign-in address ${ssoUrl}.`,
    });
  } catch (error) {
    checks.push({ name: "metadata", ok: false, message: (error as Error).message });
    return checks;
  }
  const certificate = /<(?:\w+:)?X509Certificate>\s*([^<]+?)\s*<\/(?:\w+:)?X509Certificate>/.exec(metadata)?.[1];
  if (!certificate) {
    checks.push({ name: "certificate", ok: false, message: "The metadata has no signing certificate." });
    return checks;
  }
  try {
    const parsed = new X509Certificate(Buffer.from(certificate.replace(/\s+/g, ""), "base64"));
    const expires = new Date(parsed.validTo);
    checks.push(
      expires > now
        ? {
            name: "certificate",
            ok: true,
            message: `The signing certificate is valid until ${expires.toISOString().slice(0, 10)}.`,
          }
        : {
            name: "certificate",
            ok: false,
            message: `The signing certificate expired on ${expires.toISOString().slice(0, 10)}.`,
          },
    );
  } catch {
    checks.push({ name: "certificate", ok: false, message: "The signing certificate couldn't be read." });
  }
  return checks;
}

export async function testConnectionSettings(
  settings: ConnectionSettings,
  now = new Date(),
): Promise<ConnectionCheck[]> {
  return settings.protocol === "oidc" ? checkOidc(settings) : checkSaml(settings.metadata, now);
}
