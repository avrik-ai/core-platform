/**
 * Upgrading a protected installation whose SCIM copy of an identity provider's directory already holds records, to the
 * version that seals it (docs/security.md, section 1). The records join the seal once, as they are, through
 * `core-platform trust upgrade`: a console in production refuses to start until then, and one in development does it
 * as it starts. Tables with no records yet join as a console starts, since that accepts nothing.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { afterEach, describe, expect, it, vi } from "vitest";

import { migrateCorePlatform } from "../../../src/db/migrate.ts";
import { assertTrustReady, upgradeTrust } from "../../../src/server/trust/upgrade.ts";
import { createDatabase, dropDatabase, type TestDatabase, testTrust } from "../helpers.ts";
import { migrationsUntil } from "../migrations-until.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LATER = ["scim_users", "scim_subjects", "scim_groups", "scim_group_members", "team_scim_links"];

/** A database protected on the version before, with the SCIM records `withRecords` puts in. */
async function protectedBefore(withRecords: boolean): Promise<TestDatabase> {
  const database = await createDatabase();
  // Protected before SCIM's tables existed, then upgraded to the version that added them.
  const plain = drizzle(database.pool);
  for (const [until, protect] of [
    ["0031_audit-record-mac", true],
    ["0032_identity-providers", false],
  ] as const) {
    const folder = migrationsUntil(until);
    try {
      await migrateCorePlatform(plain as never, { migrationsFolder: folder });
      if (protect) await upgradeTrust(plain as never, testTrust);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  if (withRecords) {
    // Written as that version's SCIM plugin did: the tables had no seals and no triggers then.
    const userId = crypto.randomUUID();
    await database.tamper(
      "insert into core_platform.users (id, email, name) values ($1, 'ana@before.example.com', 'Ana')",
      [userId],
    );
    await database.tamper(
      `insert into core_platform.scim_subjects (id, user_id, revision, created_at, updated_at)
       values ('subject-1', $1, 1, now(), now())`,
      [userId],
    );
    await database.tamper(
      `insert into core_platform.scim_users (id, connection_id, provisioning_domain_id, user_id, connection_user_key,
         user_name, user_name_key, primary_email, work_email_value_index, email_value_index, display_name,
         formatted_name, serialized_emails, active, order_key, created_at, updated_at)
       values ('scim-user-1', 'connection-1', 'org-1', $1, 'key-1', 'ana', 'ana', 'ana@before.example.com', '', '',
         'Ana', 'Ana', '[]', true, '1', now(), now())`,
      [userId],
    );
  }
  await migrateCorePlatform(drizzle(database.pool) as never);
  return database;
}

describe("sealing SCIM's directory on a protected installation", () => {
  const databases: TestDatabase[] = [];
  const folder = mkdtempSync(join(tmpdir(), "cp-state-"));
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const database of databases.splice(0)) await dropDatabase(database);
  });
  const production = (database: TestDatabase) => {
    vi.stubEnv("CORE_PLATFORM_STATE_DIR", join(folder, database.name));
    return assertTrustReady(database.db as never, testTrust, { production: true, log: () => undefined });
  };
  const recorded = async (database: TestDatabase) =>
    (
      await database.query<{ name: string }>("select name from core_platform.sealed_extension_tables order by name")
    ).map((row) => row.name);

  it("brings empty tables under seal as a console starts in production", async () => {
    const database = await protectedBefore(false);
    databases.push(database);
    await production(database);
    expect(await recorded(database)).toEqual(expect.arrayContaining(LATER));
  }, 120_000);

  it("refuses to start in production while they hold records, until `trust upgrade` seals them as they are", async () => {
    const database = await protectedBefore(true);
    databases.push(database);
    await expect(production(database)).rejects.toThrow(/under seal yet\. Run `core-platform trust upgrade`/);
    expect(await recorded(database)).not.toContain("scim_users");

    const lines: string[] = [];
    await upgradeTrust(database.db as never, testTrust, { log: (line) => lines.push(line) });
    expect(lines.join("\n")).toMatch(/brought .*scim_users.* under seal, with 2 record\(s\)/);
    const rows = await database.query<{ seal: string | null }>(
      "select seal from core_platform.scim_users union all select seal from core_platform.scim_subjects",
    );
    expect(rows.map((row) => Boolean(row.seal))).toEqual([true, true]);
    await production(database);
  }, 120_000);

  it("seals them as a development console starts", async () => {
    const database = await protectedBefore(true);
    databases.push(database);
    await assertTrustReady(database.db as never, testTrust, { production: false, log: () => undefined });
    expect(await recorded(database)).toEqual(expect.arrayContaining(LATER));
    const [row] = await database.query<{ seal: string | null }>("select seal from core_platform.scim_users");
    expect(row?.seal).toBeTruthy();
  }, 120_000);
});
