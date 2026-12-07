/**
 * SCIM tokens: creating one needs a verified domain, shows the token once and stores only its
 * hash; listing never shows it; revoking stops it at once and releases its people and teams, so the console can change
 * them again. Both are audited.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { fixtures } from "./console.ts";
import { API, ssoHarness } from "./harness.ts";
import { scimClient } from "./scim-client.ts";
import { scimOrg } from "./scim-org.ts";

describe("SCIM tokens", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  it("needs a verified domain first", async () => {
    const make = fixtures(harness.setup());
    const org = await make.org();
    const { person } = await make.person(org.id, "platform:org-admin");
    const refused = await person.post(`${API}/org/scim/tokens`, { name: "Okta" });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: "invalid" });
  });

  it("shows the token once, stores only its hash, and lists only its prefix", async () => {
    const org = await scimOrg(harness);
    const [row] = await database().query<{ token_hash: string; token_prefix: string }>(
      "select token_hash, token_prefix from core_platform.scim_tokens where id = $1",
      [org.tokenId],
    );
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.token_hash).not.toContain(org.token);
    expect(org.token.startsWith(String(row?.token_prefix))).toBe(true);

    const listed = await org.admin.get(`${API}/org/scim/tokens`);
    expect(listed.status).toBe(200);
    const text = await listed.text();
    expect(text).not.toContain(org.token);
    expect(JSON.parse(text)).toEqual({
      items: [
        {
          id: org.tokenId,
          name: "Okta",
          prefix: row?.token_prefix,
          createdAt: expect.any(String),
          lastUsedAt: null,
          revokedAt: null,
        },
      ],
      next: null,
    });
    // Using it records when.
    await org.client.call("GET", "/Users");
    const [used] = (
      (await (await org.admin.get(`${API}/org/scim/tokens`)).json()) as { items: { lastUsedAt: string }[] }
    ).items;
    expect(used?.lastUsedAt).toEqual(expect.any(String));
  });

  it("stops a revoked token at once and releases its people and teams", async () => {
    const org = await scimOrg(harness);
    const ana = await org.client.createUser(org.mail("ana"));
    await org.client.createGroup("Support", [String(ana.body.id)]);
    expect((await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`)).status).toBe(204);
    expect((await org.client.call("GET", "/Users")).status).toBe(401);

    const managed = await database().query(
      `select 'member' from core_platform.org_members where org_id = $1 and managed_by is not null
       union all select 'team' from core_platform.teams where org_id = $1 and managed_by is not null`,
      [org.orgId],
    );
    expect(managed).toEqual([]);
    const listed = (await (await org.admin.get(`${API}/org/scim/tokens`)).json()) as { items: { revokedAt: string }[] };
    expect(listed.items[0]?.revokedAt).toEqual(expect.any(String));
    // Revoking again changes nothing; another org's token is not found.
    expect((await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`)).status).toBe(204);
    const other = await scimOrg(harness);
    expect((await org.admin.delete(`${API}/org/scim/tokens/${other.tokenId}`)).status).toBe(404);
  });

  it("replaces a token's secret and keeps its connection, so the directory still manages its people", async () => {
    const org = await scimOrg(harness);
    const ana = await org.client.createUser(org.mail("ana"));
    const replaced = await org.admin.post(`${API}/org/scim/tokens/${org.tokenId}/replace`, {});
    expect(replaced.status).toBe(200);
    const body = (await replaced.json()) as { id: string; token: string; baseUrl: string };
    expect(body.id).toBe(org.tokenId);
    expect(body.token).toMatch(/^scim_[a-z0-9]{8}_[A-Za-z0-9]{32}$/);
    expect(body.token).not.toBe(org.token);
    // The old secret stops at once. The new one is the same connection: it sees the person, and deactivates them.
    expect((await org.client.call("GET", "/Users")).status).toBe(401);
    const next = scimClient(harness.setup().cp, body.token);
    expect((await next.call("GET", `/Users/${ana.body.id}`)).status).toBe(200);
    const [before] = await database().query<{ managed_by: string }>(
      "select managed_by from core_platform.org_members where org_id = $1 and managed_by is not null",
      [org.orgId],
    );
    expect(before?.managed_by).toBe(`identity:${org.tokenId}`);
    expect((await next.deleteUser(String(ana.body.id))).status).toBe(204);
    expect(
      await database().query("select 1 from core_platform.org_members where org_id = $1 and managed_by is not null", [
        org.orgId,
      ]),
    ).toEqual([]);
    // A revoked token has released its people, so it can't be replaced; another org's isn't found.
    await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`);
    expect((await org.admin.post(`${API}/org/scim/tokens/${org.tokenId}/replace`, {})).status).toBe(422);
    const other = await scimOrg(harness);
    expect((await org.admin.post(`${API}/org/scim/tokens/${other.tokenId}/replace`, {})).status).toBe(404);
    const rows = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and action = 'platform:scim:token-replaced'",
      [org.orgId],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(body.token);
  });

  it("audits creating and revoking", async () => {
    const org = await scimOrg(harness);
    await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`);
    const rows = await database().query<{ action: string; resource_id: string; details: Record<string, unknown> }>(
      `select action, resource_id, details from core_platform.audit_log
       where org_id = $1 and action like 'platform:scim:token-%' order by at, id`,
      [org.orgId],
    );
    expect(rows.map((row) => [row.action, row.resource_id])).toEqual([
      ["platform:scim:token-created", org.tokenId],
      ["platform:scim:token-revoked", org.tokenId],
    ]);
    expect(JSON.stringify(rows)).not.toContain(org.token);
  });
});
