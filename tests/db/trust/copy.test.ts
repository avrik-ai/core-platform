/**
 * A copy of the database alone reveals nothing usable (docs/security.md): no password can be tested against it, no
 * policy text is readable, and no key is in it.
 */
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { hashKeyedPassword, verifyKeyedPassword } from "../../../src/server/auth/password-hash.ts";
import { derive, KEY_PURPOSES, parseKeyring } from "../../../src/server/trust/keys.ts";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key.ts";
import { createTestAuthz } from "../authz/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("a copy of the database", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("can't test a password, even a common one, without the key", async () => {
    const weak = "password1234";
    const user = await make.user();
    await database().query(
      "insert into core_platform.accounts (id, user_id, account_id, provider_id, password) values ($1, $2::uuid, $2::text, 'credential', $3)",
      [newId(), user.id, await hashKeyedPassword(database().db as never, weak)],
    );
    const [row] = await database().query<{ password: string }>(
      "select password from core_platform.accounts where user_id = $1",
      [user.id],
    );
    const stored = String(row?.password);
    // With the copy alone: scrypt over the guess, as one would test a stolen hash, never matches.
    const scrypt = stored.slice(stored.indexOf("$", 4) + 1);
    expect(await verifyPassword({ hash: scrypt, password: weak })).toBe(false);
    expect(await verifyPassword({ hash: stored, password: weak }).catch(() => false)).toBe(false);
    // With the key, it does.
    expect(await verifyKeyedPassword(database().db as never, stored, weak)).toBe(true);
    // A legacy hash, by contrast, is testable: why the keyed form matters.
    expect(await verifyPassword({ hash: await hashPassword(weak), password: weak })).toBe(true);
  });

  it("holds no readable policy text and no key", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    await make.member();
    const policies = await database().query<{ cedar_text: string }>("select cedar_text from core_platform.policies");
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) expect(policy.cedar_text).not.toMatch(/permit|forbid|principal/);

    const [key] = parseKeyring(TEST_MASTER_KEY, "test");
    if (!key) throw new Error("no key");
    const secrets = [
      Buffer.from(key.key).toString("base64url"),
      Buffer.from(key.key).toString("hex"),
      ...KEY_PURPOSES.flatMap((purpose) => [
        derive(key, purpose).toString("hex"),
        derive(key, purpose).toString("base64url"),
      ]),
    ];
    const columns = await database().query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'core_platform' and data_type in ('text', 'jsonb', 'character varying')`,
    );
    for (const { table_name, column_name } of columns) {
      const rows = await database().query<{ value: string }>(
        `select "${column_name}"::text as value from core_platform."${table_name}" where "${column_name}" is not null`,
      );
      for (const { value } of rows)
        for (const secret of secrets) expect(value, `${table_name}.${column_name}`).not.toContain(secret);
    }
  });
});
