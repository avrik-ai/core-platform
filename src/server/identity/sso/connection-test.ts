/**
 * Testing a single sign-on connection: what can be checked without a person signing in at the identity provider. OIDC:
 * the discovery document, its issuer and the key set. SAML: the metadata and its signing certificate. Nothing is
 * stored; requiring single sign-on runs the same test first.
 */
import "server-only";

import { browserAddressProblem, fetchOutboundJson } from "../../auth/outbound";
import { RouteError } from "../route-error";
import { X509Certificate } from "node:crypto";

/**
 * The entity id and sign-in URL from SAML IdP metadata. Better Auth parses the rest of it, and picks the location for
 * the binding it uses, so every location in the metadata must be an address a browser can safely be sent to.
 */
export function readSamlMetadata(
  metadata: string,
  trustedOrigins: readonly string[] = [],
): { entityId: string; ssoUrl: string } {
  const entityId = /entityID="([^"]+)"/.exec(metadata)?.[1];
  const ssoUrl = /<(?:\w+:)?SingleSignOnService[^>]*Location="([^"]+)"/.exec(metadata)?.[1];
  if (!entityId || !ssoUrl) {
    throw new RouteError("invalid", "The SAML metadata needs an entityID and a SingleSignOnService location.");
  }
  for (const [, double, single] of metadata.matchAll(/Location\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const problem = browserAddressProblem(double ?? single ?? "", trustedOrigins);
    if (problem) throw new RouteError("invalid", `The SAML metadata's location ${problem}`);
  }
  return { entityId, ssoUrl };
}

export type ConnectionCheck = { name: string; ok: boolean; message: string };

export type ConnectionSettings =
  | { protocol: "oidc"; issuer: string; discoveryEndpoint: string }
  | { protocol: "saml"; metadata: string };

async function checkOidc(
  settings: { issuer: string; discoveryEndpoint: string },
  trustedOrigins: readonly string[],
): Promise<ConnectionCheck[]> {
  const fetchJson = (url: string) => fetchOutboundJson(url, trustedOrigins);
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

function checkSaml(metadata: string, now: Date, trustedOrigins: readonly string[]): ConnectionCheck[] {
  const checks: ConnectionCheck[] = [];
  try {
    const { entityId, ssoUrl } = readSamlMetadata(metadata, trustedOrigins);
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

/** Everything outside `trustedOrigins` must be a public https address. */
export async function testConnectionSettings(
  settings: ConnectionSettings,
  now = new Date(),
  trustedOrigins: readonly string[] = [],
): Promise<ConnectionCheck[]> {
  return settings.protocol === "oidc"
    ? checkOidc(settings, trustedOrigins)
    : checkSaml(settings.metadata, now, trustedOrigins);
}
