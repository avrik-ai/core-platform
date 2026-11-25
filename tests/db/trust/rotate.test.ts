/**
 * Rotating the installation key: everything moves to the new version, keeps working throughout, and a record that
 * doesn't verify stays where it is.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { trustedDatabase } from "../../../src/server/trust/database.ts";
import { formatKey, generateInstallationKey, parseKeyring } from "../../../src/server/trust/keys.ts";
import { rotateTrust, sealsByVersion } from "../../../src/server/trust/rotate.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { loadVerifiedState } from "../../../src/server/trust/state.ts";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

describe("rotating the installation key", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("moves every record, policy and statement to the new version, and access keeps working", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);

    const rotated = createTrustRuntime({
      keys: {
        id: "test",
        load: async () => parseKeyring(`${TEST_MASTER_KEY}\n${formatKey(generateInstallationKey(2))}`, "keys"),
      },
    });
    const db = trustedDatabase(drizzle(database().pool) as unknown as CorePlatformDatabase, rotated);
    const result = await rotateTrust(db, rotated);
    expect(result.version).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.resealed).toBeGreaterThan(0);
    expect(result.reencrypted).toBeGreaterThan(0);

    // What's left on version 1 moves later: passwords at sign-in, and the audit log's segments keep theirs.
    const counts = await sealsByVersion(db);
    const [later] = await database().query<{ n: number }>(
      `select (select count(*) from core_platform.accounts where password like 'cp2$1$%')
            + (select count(*) from core_platform.audit_segments where chain like 'c1.1.%') as n`,
    );
    expect(counts.get(1) ?? 0).toBe(Number(later?.n ?? 0));
    const keys = await rotated.keys();
    for (const key of [`org:${org.id}`, "builtins"]) {
      const state = await loadVerifiedState(db, keys, key, { report: false });
      expect(state.locked, key).toBeNull();
      expect(state.failures, key).toEqual([]);
    }
    const policies = await database().query<{ cedar_text: string }>("select cedar_text from core_platform.policies");
    expect(policies.every((policy) => policy.cedar_text.startsWith("p1.2."))).toBe(true);
    const { authz: after } = createTestAuthz({ ...database(), db: db as never });
    expect(await asUser(after, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
  });

  it("refuses a keyring that drops a version the installation has used", async () => {
    const dropped = createTrustRuntime({
      keys: { id: "test", load: async () => [generateInstallationKey(3)] },
    });
    await expect(rotateTrust(database().db as never, dropped)).rejects.toThrow(/Keep key version/);
  });
});

describe("rotating past a change made with SQL", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("leaves a group whose records changed with SQL where it is, still locked", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const revoked = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const [copy] = await database().query("select * from core_platform.role_assignments where id = $1", [revoked.id]);
    await database().query("delete from core_platform.role_assignments where id = $1", [revoked.id]);
    // Put back exactly as it was, seal and all: the seal verifies, the org's statement doesn't.
    const columns = Object.keys(copy ?? {});
    await database().tamper(
      `insert into core_platform.role_assignments (${columns.join(", ")})
       select ${columns.join(", ")} from jsonb_populate_record(null::core_platform.role_assignments, $1::jsonb)`,
      [JSON.stringify(copy)],
    );
    const rotated = createTrustRuntime({
      keys: {
        id: "test",
        load: async () => parseKeyring(`${TEST_MASTER_KEY}\n${formatKey(generateInstallationKey(2))}`, "keys"),
      },
    });
    const db = trustedDatabase(drizzle(database().pool) as unknown as CorePlatformDatabase, rotated);
    const result = await rotateTrust(db, rotated);
    expect(result.skipped).toBeGreaterThan(0);
    const [state] = await database().query<{ statement: string }>(
      "select statement from core_platform.authz_versions where key = $1",
      [`org:${org.id}`],
    );
    expect(state?.statement.startsWith("t1.1.")).toBe(true);
    const { authz: after } = createTestAuthz({ ...database(), db: db as never });
    expect(await asUser(after, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
  });
});
