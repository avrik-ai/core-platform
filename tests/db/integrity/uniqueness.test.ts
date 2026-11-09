/** US4: storage rejects duplicates (FR-007), and only among records that aren't removed (FR-011b). */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, outcome, PG, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("duplicates", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("user emails, ignoring letter case", async () => {
    await make.user({ email: "Ada@Example.com" });
    expect(await outcome(make.user({ email: "ada@example.COM" }))).toBe(PG.uniqueViolation);
  });

  it("org slugs", async () => {
    await make.org({ slug: "acme" });
    expect(await outcome(make.org({ slug: "acme" }))).toBe(PG.uniqueViolation);
  });

  it("App slugs within an org, but not across orgs", async () => {
    const [first, second] = [await make.org(), await make.org()];
    await make.app(first.id, { slug: "analytics" });
    expect(await outcome(make.app(first.id, { slug: "analytics" }))).toBe(PG.uniqueViolation);
    expect(await outcome(make.app(second.id, { slug: "analytics" }))).toBe("ok");
  });

  it("team names within an org, ignoring letter case", async () => {
    const [first, second] = [await make.org(), await make.org()];
    await make.team(first.id, { name: "Analysts" });
    expect(await outcome(make.team(first.id, { name: "analysts" }))).toBe(PG.uniqueViolation);
    expect(await outcome(make.team(second.id, { name: "Analysts" }))).toBe("ok");
  });

  it("service account names within an org, ignoring letter case", async () => {
    const org = await make.org();
    await make.serviceAccount(org.id, { name: "Ingest" });
    expect(await outcome(make.serviceAccount(org.id, { name: "INGEST" }))).toBe(PG.uniqueViolation);
  });

  it("cloud provider accounts within an org, whether org-wide or for an App, but not across orgs", async () => {
    const [first, second] = [await make.org(), await make.org()];
    const app = await make.app(first.id);
    await make.cloudAccount(first.id, { provider: "aws", external_id: "123456789012" });
    expect(
      await outcome(make.cloudAccount(first.id, { provider: "aws", external_id: "123456789012", app_id: app.id })),
    ).toBe(PG.uniqueViolation);
    expect(await outcome(make.cloudAccount(first.id, { provider: "gcp", external_id: "123456789012" }))).toBe("ok");
    expect(await outcome(make.cloudAccount(second.id, { provider: "aws", external_id: "123456789012" }))).toBe("ok");
  });

  it("entitlements per module within an org", async () => {
    const org = await make.org();
    await make.entitlement(org.id, { module_id: "insights" });
    expect(await outcome(make.entitlement(org.id, { module_id: "insights" }))).toBe(PG.uniqueViolation);
  });

  it("org memberships and team memberships", async () => {
    const { org, user } = await make.member();
    expect(await outcome(make.orgMember(org.id, user.id))).toBe(PG.uniqueViolation);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, user.id);
    expect(await outcome(make.teamMember(team.id, org.id, user.id))).toBe(PG.uniqueViolation);
  });

  it("role names among built-in roles and within each org, ignoring letter case", async () => {
    const [first, second] = [await make.org(), await make.org()];
    const builtIn = `Viewer ${newId().slice(-8)}`;
    await make.role(null, { name: builtIn });
    expect(await outcome(make.role(null, { name: builtIn.toUpperCase() }))).toBe(PG.uniqueViolation);
    // An org can have a role named like a built-in one, and two orgs can share a name.
    expect(await outcome(make.role(first.id, { name: builtIn }))).toBe("ok");
    expect(await outcome(make.role(second.id, { name: builtIn }))).toBe("ok");
    expect(await outcome(make.role(first.id, { name: builtIn.toLowerCase() }))).toBe(PG.uniqueViolation);
  });

  it("role assignments, for the whole org and for one App", async () => {
    const { org, user } = await make.member();
    const app = await make.app(org.id);
    const role = await make.role(org.id, { scope: "app" });
    const assignment = { org_id: org.id, role_id: role.id, principal_type: "user", user_id: user.id };
    await make.roleAssignment(assignment);
    expect(await outcome(make.roleAssignment(assignment))).toBe(PG.uniqueViolation);
    await make.roleAssignment({ ...assignment, app_id: app.id });
    expect(await outcome(make.roleAssignment({ ...assignment, app_id: app.id }))).toBe(PG.uniqueViolation);
  });

  it("module registry entries", async () => {
    await make.module({ module_id: "forecast" });
    expect(await outcome(make.module({ module_id: "forecast" }))).toBe(PG.uniqueViolation);
  });

  it("API key prefixes and hashes", async () => {
    const org = await make.org();
    const serviceAccount = await make.serviceAccount(org.id);
    const key = await make.apiKey(org.id, serviceAccount.id);
    expect(await outcome(make.apiKey(org.id, serviceAccount.id, { key_prefix: key.key_prefix }))).toBe(
      PG.uniqueViolation,
    );
    expect(await outcome(make.apiKey(org.id, serviceAccount.id, { key_hash: key.key_hash }))).toBe(PG.uniqueViolation);
  });
});

describe("uniqueness of removed records (FR-011b)", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it.each([
    ["org slug", "orgs", async () => ({ row: { slug: "reused-slug" }, make: (row: Row) => make.org(row) })],
    ["user email", "users", async () => ({ row: { email: "reused@example.com" }, make: (row: Row) => make.user(row) })],
    [
      "App slug",
      "apps",
      async () => {
        const org = await make.org();
        return { row: { slug: "reused-app" }, make: (row: Row) => make.app(org.id, row) };
      },
    ],
    [
      "team name",
      "teams",
      async () => {
        const org = await make.org();
        return { row: { name: "Reused" }, make: (row: Row) => make.team(org.id, row) };
      },
    ],
    [
      "service account name",
      "service_accounts",
      async () => {
        const org = await make.org();
        return { row: { name: "Reused" }, make: (row: Row) => make.serviceAccount(org.id, row) };
      },
    ],
  ])("a removed record's %s can be reused, and restoring it then fails", async (_label, table, setup) => {
    const { row, make: create } = await setup();
    const original = await create(row);
    await database().query(`update core_platform.${table} set removed_at = now() where id = $1`, [original.id]);

    expect(await outcome(create(row))).toBe("ok");
    expect(
      await outcome(
        database().query(`update core_platform.${table} set removed_at = null where id = $1`, [original.id]),
      ),
    ).toBe(PG.uniqueViolation);
  });
});
