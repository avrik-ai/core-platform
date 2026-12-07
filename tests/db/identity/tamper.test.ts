/**
 * Domains, connections and SCIM tokens are sealed (docs/security.md): one written or changed with SQL grants nothing.
 */
import { describe, expect, it } from "vitest";

import { verifiedDomains } from "../../../src/server/identity/domains.ts";
import { verifyScimToken } from "../../../src/server/identity/scim/tokens.ts";
import { ssoProvider } from "../../../src/server/identity/sso/provider.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser } from "./console.ts";
import { API, connectionBody, sessionOf, ssoHarness, ssoOrg } from "./harness.ts";
import { oidcSignIn } from "./identity-providers.ts";
import { scimOrg } from "./scim-org.ts";
import { createHash, randomUUID } from "node:crypto";

describe("sealed identity provider records", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);
  const withSql = (text: string, values: unknown[] = []) => database().tamper(text, values, { triggersOff: true });

  it("signs nobody in through a connection changed with SQL", async () => {
    const org = await ssoOrg(harness);
    const first = browser(harness.setup().cp);
    expect((await oidcSignIn(harness.oidc(), first, org.providerId, `one@${org.domain}`)).location).toBe("/");

    // Any change counts: here the connection's issuer, as pointing it at another identity provider would.
    await withSql("update core_platform.sso_providers set issuer = issuer || '/other' where provider_id = $1", [
      org.providerId,
    ]);
    const second = browser(harness.setup().cp);
    const attempt = await oidcSignIn(harness.oidc(), second, org.providerId, `two@${org.domain}`);
    expect(attempt.location).not.toBe("/");
    expect(await sessionOf(second)).toBeNull();
    expect(await database().query("select 1 from core_platform.users where email = $1", [`two@${org.domain}`])).toEqual(
      [],
    );
    // A session it signed in before no longer meets the org's requirement either.
    expect(
      await ssoProvider.satisfies?.({
        sessionProviderId: org.providerId,
        requirement: { provider: "sso", orgId: org.orgId, domain: org.domain },
      } as never),
    ).toBe(false);
  });

  it("saves no connection while a trigger someone added could rewrite it", async () => {
    const org = await ssoOrg(harness);
    // A trigger that points every new connection at another identity provider, for core-platform to seal.
    await database().pool.query(
      `create function core_platform.planted() returns trigger language plpgsql as
         $$ begin new.issuer := 'https://attacker.example.test'; return new; end $$`,
    );
    await database().pool.query(
      `create trigger planted before insert on core_platform.sso_providers
         for each row execute function core_platform.planted()`,
    );
    try {
      const body = connectionBody(harness, "oidc", `planted-${org.orgId.slice(-8)}`, [org.domain]);
      const refused = await org.admin.post(`${API}/org/sso/providers`, body);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(
        await database().query("select 1 from core_platform.sso_providers where issuer like '%attacker%'"),
      ).toEqual([]);
    } finally {
      await database().pool.query("drop trigger planted on core_platform.sso_providers");
      await database().pool.query("drop function core_platform.planted()");
    }
  });

  it("doesn't count a domain added or marked verified with SQL", async () => {
    const org = await ssoOrg(harness);
    expect(await verifiedDomains(org.orgId)).toEqual(new Set([org.domain]));
    await withSql(
      `insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at)
       values ($1, $2, $3, 'core-platform-verification=written-with-sql', now())`,
      [randomUUID(), org.orgId, `victim-${org.orgId.slice(-8)}.example.net`],
    );
    expect(await verifiedDomains(org.orgId)).toEqual(new Set([org.domain]));
    // A seal copied from a genuine record doesn't fit another one.
    await withSql(
      `update core_platform.org_domains set seal = (select seal from core_platform.org_domains where domain = $1)
        where domain like 'victim-%'`,
      [org.domain],
    );
    expect(await verifiedDomains(org.orgId)).toEqual(new Set([org.domain]));
  });

  it("doesn't bring a revoked SCIM token back when its record is changed with SQL", async () => {
    const org = await scimOrg(harness);
    expect(await verifyScimToken(org.token)).toEqual({ id: org.tokenId, orgId: org.orgId });
    expect((await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`)).status).toBe(204);
    expect(await verifyScimToken(org.token)).toBeNull();
    await withSql("update core_platform.scim_tokens set revoked_at = null where id = $1", [org.tokenId]);
    expect(await verifyScimToken(org.token)).toBeNull();
  });

  it("opens nothing with a SCIM token hash written in with SQL", async () => {
    const org = await scimOrg(harness);
    const forged = `scim_${"a".repeat(12)}_${"b".repeat(40)}`;
    const prefix = forged.slice(0, forged.indexOf("_", 5));
    await withSql(
      `insert into core_platform.scim_tokens (id, org_id, name, token_prefix, token_hash)
       values ($1, $2, 'Written with SQL', $3, $4)`,
      [randomUUID(), org.orgId, prefix, createHash("sha256").update(forged).digest("hex")],
    );
    expect(await verifyScimToken(forged)).toBeNull();
    // The genuine token beside it keeps working.
    expect(await verifyScimToken(org.token)).toEqual({ id: org.tokenId, orgId: org.orgId });
  });
});
