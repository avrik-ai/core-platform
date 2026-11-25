/** A token-signing key added with SQL is neither trusted nor published. */
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { createTestAuth, request } from "../../auth/helpers.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, tamperAlerts } from "./support.ts";

describe("attack: a token-signing key added with SQL", () => {
  const database = migratedDatabase();

  it("isn't published, and a token signed with it is refused", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database());
    const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const kid = newId();
    await database().tamper(
      `insert into core_platform.jwks (id, public_key, private_key, alg, crv, created_at)
       values ($1, $2, 'not-a-real-private-key', 'EdDSA', 'Ed25519', now())`,
      [kid, JSON.stringify(await exportJWK(publicKey))],
    );
    const published = await (await request(setup.auth, "/api/core-platform/v1/auth/jwks")).json();
    expect((published as { keys: { kid: string }[] }).keys.map((key) => key.kid)).not.toContain(kid);

    const token = await new SignJWT({ org: newId() })
      .setProtectedHeader({ alg: "EdDSA", kid })
      .setSubject(newId())
      .setIssuer("http://localhost:3100")
      .setAudience("http://localhost:3100")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    // The request's identity comes from the token, if anything accepted it.
    const { authenticateRequest } = await import("../../../../src/server/auth/identity.ts");
    const identity = await authenticateRequest(
      setup.auth,
      new Request("http://localhost:3100/api/core-platform/v1/audit", {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(identity).toBeNull();
    expect(await tamperAlerts(database(), { table: "jwks" })).not.toEqual([]);
  });
});
