/** A posted SAML response signed or digested with SHA-1 or MD5 is refused before the plugin reads it. */
import { describe, expect, it } from "vitest";

import { refuseWeakSamlSignature } from "../../../src/server/identity/sso/saml-algorithms.ts";

const response = (signature: string, digest: string) =>
  Buffer.from(
    `<samlp:Response><ds:Signature><ds:SignedInfo><ds:SignatureMethod Algorithm="${signature}"/><ds:Reference><ds:DigestMethod Algorithm='${digest}'/></ds:Reference></ds:SignedInfo></ds:Signature></samlp:Response>`,
  ).toString("base64");

const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";

describe("refuseWeakSamlSignature", () => {
  const path = "/sso/saml2/sp/acs/acme";

  it("lets SHA-256 through, and anything that isn't a SAML response", () => {
    expect(() => refuseWeakSamlSignature(path, { SAMLResponse: response(RSA_SHA256, SHA256) })).not.toThrow();
    expect(() => refuseWeakSamlSignature(path, {})).not.toThrow();
    expect(() =>
      refuseWeakSamlSignature("/sign-in/email", { SAMLResponse: response("x#rsa-sha1", SHA256) }),
    ).not.toThrow();
  });

  it("refuses a SHA-1 or MD5 signature, and a SHA-1 digest", () => {
    for (const [signature, digest] of [
      ["http://www.w3.org/2000/09/xmldsig#rsa-sha1", SHA256],
      ["http://www.w3.org/2000/09/xmldsig#dsa-sha1", SHA256],
      ["http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha1", SHA256],
      ["http://www.w3.org/2001/04/xmldsig-more#rsa-md5", SHA256],
      [RSA_SHA256, "http://www.w3.org/2000/09/xmldsig#sha1"],
    ] as const) {
      expect(() => refuseWeakSamlSignature(path, { SAMLResponse: response(signature, digest) }), signature).toThrow(
        /SHA-1/,
      );
    }
  });
});
