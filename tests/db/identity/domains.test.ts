/**
 * Email domains: a TXT record proves ownership, a domain belongs to one
 * org, and removal is refused while single sign-on depends on it. Every change is audited.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { fixtures } from "./console.ts";
import { API, ssoHarness, ssoOrg } from "./harness.ts";

describe("email domains", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  async function admin() {
    const make = fixtures(harness.setup());
    const org = await make.org();
    const { person } = await make.person(org.id, "platform:org-admin");
    return { org, person };
  }

  const audited = async (orgId: string) =>
    (
      await database().query<{ action: string; resource_id: string }>(
        "select action, resource_id from core_platform.audit_log where org_id = $1 and action like 'platform:sso:domain-%' order by at, id",
        [orgId],
      )
    ).map((row) => row.action);

  it("gives a TXT record, verifies only when it matches, and audits both", async () => {
    const { org, person } = await admin();
    const added = await person.post(`${API}/org/domains`, { domain: "Proof.Example.com" });
    expect(added.status).toBe(201);
    const row = (await added.json()) as { domain: string; verifiedAt: null; record: { name: string; value: string } };
    expect(row).toMatchObject({ domain: "proof.example.com", verifiedAt: null, ssoRequired: false });
    expect(row.record.name).toBe("_core-platform-verification.proof.example.com");
    expect(row.record.value).toMatch(/^core-platform-verification=[A-Za-z0-9_-]{32}$/);

    harness.dns.publish(row.record.name, "something else");
    const early = await person.post(`${API}/org/domains/proof.example.com/verify`);
    expect(early.status).toBe(422);
    expect(await early.json()).toMatchObject({ error: "invalid", record: row.record });

    harness.dns.publish(row.record.name, row.record.value);
    const verified = await person.post(`${API}/org/domains/proof.example.com/verify`);
    expect(verified.status).toBe(200);
    expect(((await verified.json()) as { verifiedAt: string | null }).verifiedAt).not.toBeNull();
    expect(await audited(org.id)).toEqual(["platform:sso:domain-added", "platform:sso:domain-verified"]);
  });

  it("returns the same record when the org adds a domain again", async () => {
    const { person } = await admin();
    const domain = `again-${Date.now()}.example.com`;
    const first = (await (await person.post(`${API}/org/domains`, { domain })).json()) as { record: unknown };
    const second = await person.post(`${API}/org/domains`, { domain });
    expect(second.status).toBe(201);
    expect(((await second.json()) as { record: unknown }).record).toEqual(first.record);
  });

  it("refuses a domain another org has verified as taken, without naming the org", async () => {
    const owner = await admin();
    const other = await admin();
    const domain = `held-${Date.now()}.example.com`;
    const row = (await (await owner.person.post(`${API}/org/domains`, { domain })).json()) as {
      record: { name: string; value: string };
    };
    harness.dns.publish(row.record.name, row.record.value);
    expect((await owner.person.post(`${API}/org/domains/${domain}/verify`)).status).toBe(200);
    const refused = await other.person.post(`${API}/org/domains`, { domain });
    expect(refused.status).toBe(409);
    const body = await refused.text();
    expect(JSON.parse(body)).toMatchObject({ error: "taken" });
    expect(body).not.toContain(owner.org.id);
    expect(body).not.toContain(owner.org.slug);
    // Nor can it verify or remove it.
    expect((await other.person.post(`${API}/org/domains/${domain}/verify`)).status).toBe(404);
    expect((await other.person.delete(`${API}/org/domains/${domain}`)).status).toBe(404);
  });

  it("doesn't let a claim nobody proved keep a domain from its owner", async () => {
    const squatter = await admin();
    const owner = await admin();
    const domain = `claimed-${Date.now()}.example.com`;
    expect((await squatter.person.post(`${API}/org/domains`, { domain })).status).toBe(201);
    // The owner isn't told it's claimed, gets a record of its own, and holds the domain once that's in its DNS.
    const added = await owner.person.post(`${API}/org/domains`, { domain });
    expect(added.status).toBe(201);
    const row = (await added.json()) as { record: { name: string; value: string } };
    harness.dns.publish(row.record.name, row.record.value);
    expect((await owner.person.post(`${API}/org/domains/${domain}/verify`)).status).toBe(200);
    // The other claim can no longer be verified, whatever its DNS record says.
    const late = await squatter.person.post(`${API}/org/domains/${domain}/verify`);
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: "taken" });
    // And the database holds one verified claim at most, even past the route's check.
    await expect(
      database().query("update core_platform.org_domains set verified_at = now() where org_id = $1 and domain = $2", [
        squatter.org.id,
        domain,
      ]),
    ).rejects.toThrow();
  });

  it("refuses anything that isn't a domain", async () => {
    const { person } = await admin();
    for (const domain of ["", "localhost", "not a domain", `${"x".repeat(250)}.com`, 42]) {
      const response = await person.post(`${API}/org/domains`, { domain });
      expect(response.status).toBe(422);
    }
  });

  it("refuses removal while a connection lists the domain, then removes it and frees it", async () => {
    const org = await ssoOrg(harness);
    const inUse = await org.admin.delete(`${API}/org/domains/${org.domain}`);
    expect(inUse.status).toBe(422);
    expect(await inUse.json()).toMatchObject({ error: "invalid" });
    expect((await org.admin.delete(`${API}/org/sso/providers/${org.providerId}`)).status).toBe(204);
    expect((await org.admin.delete(`${API}/org/domains/${org.domain}`)).status).toBe(204);
    expect(await audited(org.orgId)).toContain("platform:sso:domain-removed");
    const next = await admin();
    expect((await next.person.post(`${API}/org/domains`, { domain: org.domain })).status).toBe(201);
  });

  it("refuses removal with lockout while single sign-on is required", async () => {
    const org = await ssoOrg(harness, { required: true });
    // Once single sign-on is required, only sessions through the org's connection reach it.
    const admin = org.ssoAdmin ?? org.admin;
    const listed = (await (await admin.get(`${API}/org/domains`)).json()) as { items: { ssoRequired: boolean }[] };
    expect(listed.items).toEqual([expect.objectContaining({ domain: org.domain, ssoRequired: true })]);
    const refused = await admin.delete(`${API}/org/domains/${org.domain}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "lockout" });
  });
});
