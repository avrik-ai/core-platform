/**
 * Upgrading an installation that's already protected (docs/security.md) to the version with single sign-on and SCIM.
 * Their sealed tables arrive empty, so `migrate` is the only step: every org's records still verify, the console starts,
 * and what an org then sets up is sealed.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateCorePlatform } from "../../../src/db/migrate.ts";
import { upgradeTrust } from "../../../src/server/trust/upgrade.ts";
import { parseTrustArgs, runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { createDatabase, dropDatabase, type TestDatabase, testTrust } from "../helpers.ts";
import { migrationsUntil } from "../migrations-until.ts";
import { createTestConsole, fixtures } from "./console.ts";
import { verifiedDomain } from "./harness.ts";
import { fakeDns } from "./identity-providers.ts";
import { rmSync } from "node:fs";

describe("upgrading a protected installation", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createDatabase();
    const folder = migrationsUntil("0031_audit-record-mac");
    try {
      const plain = drizzle(database.pool);
      await migrateCorePlatform(plain as never, { migrationsFolder: folder });
      await upgradeTrust(plain as never, testTrust);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 120_000);
  afterAll(() => dropDatabase(database));

  async function trustVerify() {
    const lines: string[] = [];
    const command = parseTrustArgs(["trust", "verify"], { DATABASE_URL: database.url });
    if ("error" in command) throw new Error(command.error);
    const write = (line: string) => lines.push(line);
    const code = await runTrustCommand(command, { log: write, error: write });
    return { code, output: lines.join("\n") };
  }

  it("needs only the migrations, and seals what an org sets up afterwards", async () => {
    const orgId = crypto.randomUUID();
    await database.query("insert into core_platform.orgs (id, name, slug) values ($1, 'Before', 'before')", [orgId]);
    await migrateCorePlatform(drizzle(database.pool) as never);
    const upgraded = await trustVerify();
    expect(upgraded.code, upgraded.output).toBe(0);

    const dns = fakeDns();
    const setup = await createTestConsole(database, { resolveTxt: dns.resolveTxt });
    await setup.cp.start();
    const { person: admin } = await fixtures(setup).person(orgId, "platform:org-admin");
    await verifiedDomain({ dns } as never, admin, "before.example.com");
    const [domain] = await database.query<{ seal: string | null }>("select seal from core_platform.org_domains");
    expect(domain?.seal).toBeTruthy();
    const used = await trustVerify();
    expect(used.code, used.output).toBe(0);
  });
});
