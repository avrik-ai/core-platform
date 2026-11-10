/** US5: development seed data (FR-031 to FR-033, research R14). */
import { describe, expect, it } from "vitest";

import { DEMO, SeedRefusedError, seedDemoData } from "../../src/db/seed.ts";
import { emptyDatabase, migratedDatabase } from "./helpers.ts";

const ALLOWED = { CORE_PLATFORM_ALLOW_SEED: "true" };

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SeedRefusedError) return error.reason;
    throw error;
  }
  throw new Error("Expected seeding to refuse");
}

describe("seeding a migrated database", () => {
  const database = migratedDatabase();
  const counts = () =>
    database().query<{ orgs: number; apps: number; users: number; members: number }>(`
      select (select count(*)::int from core_platform.orgs) as orgs,
             (select count(*)::int from core_platform.apps) as apps,
             (select count(*)::int from core_platform.users) as users,
             (select count(*)::int from core_platform.org_members) as members`);

  it("refuses unless CORE_PLATFORM_ALLOW_SEED=true, changing nothing (FR-032)", async () => {
    expect(await refusal(seedDemoData(database().db, { env: {} }))).toBe("not-allowed");
    expect(await refusal(seedDemoData(database().db, { env: { CORE_PLATFORM_ALLOW_SEED: "1" } }))).toBe("not-allowed");
    expect(await counts()).toEqual([{ orgs: 0, apps: 0, users: 0, members: 0 }]);
  });

  it("always refuses in production, even when allowed", async () => {
    expect(await refusal(seedDemoData(database().db, { env: { ...ALLOWED, NODE_ENV: "production" } }))).toBe(
      "production",
    );
    expect(await counts()).toEqual([{ orgs: 0, apps: 0, users: 0, members: 0 }]);
  });

  it("creates the demo org, App and admin user with an active membership (FR-031)", async () => {
    expect(await seedDemoData(database().db, { env: ALLOWED })).toEqual({ created: 4 });
    const [row] = await database().query(`
      select o.slug as org, a.slug as app, u.email, m.status
        from core_platform.org_members m
        join core_platform.orgs o on o.id = m.org_id
        join core_platform.users u on u.id = m.user_id
        join core_platform.apps a on a.org_id = o.id`);
    expect(row).toEqual({ org: "demo", app: "demo-app", email: "admin@example.com", status: "active" });
  });

  it("creates nothing and overwrites nothing when run again", async () => {
    await database().query("update core_platform.orgs set name = 'Renamed by a developer' where id = $1", [DEMO.orgId]);
    expect(await seedDemoData(database().db, { env: ALLOWED })).toEqual({ created: 0 });
    const [org] = await database().query("select name from core_platform.orgs where id = $1", [DEMO.orgId]);
    expect(org?.name).toBe("Renamed by a developer");
    expect(await counts()).toEqual([{ orgs: 1, apps: 1, users: 1, members: 1 }]);
  });

  it("contains no real people, passwords, keys or credentials (FR-033)", async () => {
    const emails = await database().query<{ email: string }>("select email from core_platform.users");
    expect(emails.every((row) => row.email.endsWith("@example.com"))).toBe(true);
    const secrets = await database().query<{ keys: number; clouds: number }>(`
      select (select count(*)::int from core_platform.api_keys) as keys,
             (select count(*)::int from core_platform.cloud_accounts) as clouds`);
    expect(secrets).toEqual([{ keys: 0, clouds: 0 }]);
    // The demo users have no way to sign in: no passwords, sessions or pending links.
    const credentials = await database().query(`
      select (select count(*)::int from core_platform.accounts) as accounts,
             (select count(*)::int from core_platform.sessions) as sessions,
             (select count(*)::int from core_platform.verifications) as verifications`);
    expect(credentials).toEqual([{ accounts: 0, sessions: 0, verifications: 0 }]);
  });
});

describe("seeding before migrating", () => {
  const database = emptyDatabase();

  it("refuses until migrations have run", async () => {
    expect(await refusal(seedDemoData(database().db, { env: ALLOWED }))).toBe("pending");
  });
});
