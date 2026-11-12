/**
 * T055: the SCIM plugin's application-owned mode, as feature 003 uses it (research R12). It authenticates with our
 * tokens through verifyBearerToken, keeps the directory in its own tables, and serves Users and Groups over HTTP.
 * Groups reach projection only as role grants, inside the plugin's transaction, so memberships and teams are
 * reconciled from the plugin's tables after each request instead (src/server/auth/scim.ts).
 */
import { describe, expect, it } from "vitest";

import { createScimToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, createTestAuth } from "./helpers.ts";
import { scimClient } from "./scim-helpers.ts";

describe("the SCIM plugin, as feature 003 uses it", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("serves Users and Groups for our token's connection, and keeps them in its own tables", async () => {
    const setup = createTestAuth(database());
    const org = await make.org();
    await database().query(
      "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, 'spike.example.com', 'token-spike-domain', now())",
      [org.id],
    );
    const { token } = await createScimToken(
      { db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL },
      { orgId: String(org.id), name: "IdP" },
    );
    const client = scimClient(setup.auth, token);

    expect((await client.call("GET", "/ServiceProviderConfig")).status).toBe(200);
    const user = await client.createUser("spike@spike.example.com");
    expect(user.status).toBe(201);
    const group = await client.createGroup("Spike group", [String(user.body.id)]);
    expect(group.status).toBe(201);

    const [scimUser] = await database().query<{ provisioning_domain_id: string }>(
      "select provisioning_domain_id from core_platform.scim_users where id = $1",
      [user.body.id],
    );
    expect(scimUser?.provisioning_domain_id).toBe(org.id);
    expect(
      await database().query("select 1 from core_platform.scim_group_members where group_id = $1", [group.body.id]),
    ).toHaveLength(1);
    // Provisioned people have no password or social account: they sign in through SSO.
    expect(
      await database().query(
        "select 1 from core_platform.accounts a join core_platform.users u on u.id = a.user_id where u.email = 'spike@spike.example.com'",
      ),
    ).toEqual([]);
  });
});
