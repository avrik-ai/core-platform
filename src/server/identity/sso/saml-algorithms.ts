import "server-only";

import { APIError } from "better-auth/api";

const WEAK_SAML_ALGORITHM = /Algorithm\s*=\s*["'][^"']*(?:#(?:rsa|dsa|ecdsa|hmac)-sha1|xmldsig#sha1|md5)["']/i;

/**
 * Refuses a posted SAML response whose signature or digest uses SHA-1 or MD5, before the plugin reads it. Collisions
 * on SHA-1 are practical, and the plugin's own check covers only the algorithm named beside a redirected message.
 */
export function refuseWeakSamlSignature(path: string | undefined, body: unknown): void {
  if (!path?.startsWith("/sso/saml2/")) return;
  const response = (body as { SAMLResponse?: unknown } | null)?.SAMLResponse;
  if (typeof response !== "string") return;
  if (WEAK_SAML_ALGORITHM.test(Buffer.from(response, "base64").toString("utf8"))) {
    throw new APIError("BAD_REQUEST", {
      code: "SAML_WEAK_ALGORITHM",
      message: "The identity provider signed with SHA-1. Set it to sign with RSA-SHA256 or stronger.",
    });
  }
}
