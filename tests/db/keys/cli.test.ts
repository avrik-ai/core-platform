/**
 * The service account and key CLI against real Postgres (008 task T024, research R13): usage errors exit 2, a created
 * key authenticates, rotation and revocation work, and each change records the operator as its actor.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { parseKeysArgs, runKeysCommand } from "../../../src/tools/keys-cli.ts";
import { isKeysCommand, KEYS_USAGE } from "../../../src/tools/keys-usage.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestKeys, keysWorlds, type TestKeys } from "./helpers.ts";

describe("keys CLI", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  async function cli(...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseKeysArgs(args, { DATABASE_URL: "postgres://unused" });
    if ("error" in command) return { code: EXIT_CODES.usage, out: "", err: command.error };
    const code = await runKeysCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  const bearer = (key: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${key}` } });
  const keyIn = (out: string) => out.split("\n").find((line) => /^acp_[a-z0-9]{8}_[A-Za-z0-9]{32}$/.test(line)) ?? "";

  it("refuses bad usage with exit code 2", async () => {
    expect(isKeysCommand(["keys", "sa", "list"])).toBe(true);
    expect(isKeysCommand(["authz"])).toBe(false);
    expect(KEYS_USAGE).toContain("core-platform keys rotate");
    for (const args of [
      ["keys", "nothing"],
      ["keys", "sa", "list"],
      ["keys", "sa", "create", "--org", "acme"],
      ["keys", "create", "--org", "acme", "--service-account", "Bot", "--name", "K"],
      ["keys", "create", "--org", "acme", "--service-account", "Bot", "--name", "K", "--days", "0"],
      ["keys", "create", "--org", "acme", "--service-account", "Bot", "--name", "K", "--days", "forever"],
      ["keys", "rotate", "--org", "acme", "--id", "x", "--overlap", "2d"],
      ["keys", "revoke", "--org", "acme", "--id"],
      ["keys", "revoke", "--org", "acme", "--id", "x", "extra"],
      ["keys", "revoke", "--org", "acme", "--id", "x", "--unknown", "y"],
    ]) {
      const result = await cli(...args);
      expect(result.code, args.join(" ")).toBe(EXIT_CODES.usage);
      expect(result.err, args.join(" ")).not.toBe("");
    }
    expect(parseKeysArgs(["keys", "revoke", "--org", "acme", "--id", "x"], {})).toEqual({
      error: "No database: pass --database-url or set DATABASE_URL",
    });
  });

  it("creates a service account and a key that authenticates, then rotates and revokes it", async () => {
    const { org, sales } = await worlds.org();
    const slug = String(org.slug);
    const created = await cli("keys", "sa", "create", "--org", slug, "--name", "Nightly", "--app", String(sales.slug));
    expect(created.code).toBe(EXIT_CODES.ok);
    expect(created.out).toContain("in App Sales");
    expect((await cli("keys", "sa", "list", "--org", slug)).out).toMatch(/Nightly\tApp Sales\tactive\t0 usable keys/);

    const key = await cli(
      "keys",
      "create",
      "--org",
      slug,
      "--service-account",
      "nightly",
      "--name",
      "Job",
      "--days",
      "90",
    );
    expect(key.code).toBe(EXIT_CODES.ok);
    const secret = keyIn(key.out);
    expect(await authenticateRequest(setup.directory.auth, bearer(secret))).toMatchObject({
      principal: { type: "service_account", name: "Nightly" },
      appId: sales.id,
    });
    const keyId = /\(([0-9a-f-]{36})\)/.exec(key.out)?.[1] as string;

    const rotated = await cli("keys", "rotate", "--org", slug, "--id", keyId, "--overlap", "none");
    expect(rotated.code).toBe(EXIT_CODES.ok);
    expect(rotated.out).toContain("no longer works");
    const replacement = keyIn(rotated.out);
    expect(await authenticateRequest(setup.directory.auth, bearer(secret))).toBeNull();
    expect(await authenticateRequest(setup.directory.auth, bearer(replacement))).not.toBeNull();
    expect((await cli("keys", "rotate", "--org", slug, "--id", keyId, "--overlap", "1h")).code).toBe(EXIT_CODES.usage);

    const newId = /New key ([0-9a-f-]{36})/.exec(rotated.out)?.[1] as string;
    expect((await cli("keys", "revoke", "--org", slug, "--id", newId)).code).toBe(EXIT_CODES.ok);
    expect(await authenticateRequest(setup.directory.auth, bearer(replacement))).toBeNull();

    const rows = await database().query<{ action: string; actor_type: string; actor_label: string; source: string }>(
      `select action, actor_type, actor_label, source from core_platform.audit_log
        where org_id = $1 and kind = 'admin_change' order by at, id`,
      [org.id],
    );
    const changes = rows.filter((row) => row.source === "cli");
    expect(changes.map((row) => row.action)).toEqual([
      "platform:serviceaccount:created",
      "platform:auth:api-key-created",
      "platform:auth:api-key-rotated",
      "platform:auth:api-key-revoked",
    ]);
    for (const row of changes) expect(row).toMatchObject({ actor_type: "system", actor_label: "core-platform CLI" });
    const [creator] = await database().query<{ created_by_type: string; created_by_label: string }>(
      "select created_by_type, created_by_label from core_platform.api_keys where id = $1",
      [keyId],
    );
    expect(creator).toEqual({ created_by_type: "system", created_by_label: "core-platform CLI" });
  });

  it("answers not found for another org's records and unknown names", async () => {
    const { org } = await worlds.org();
    const other = await worlds.org();
    await cli("keys", "sa", "create", "--org", String(other.org.slug), "--name", "Theirs");
    expect((await cli("keys", "sa", "list", "--org", "no-such-org")).code).toBe(EXIT_CODES.notFound);
    expect(
      (
        await cli(
          "keys",
          "create",
          "--org",
          String(org.slug),
          "--service-account",
          "Theirs",
          "--name",
          "K",
          "--days",
          "30",
        )
      ).code,
    ).toBe(EXIT_CODES.notFound);
    expect(
      (await cli("keys", "revoke", "--org", String(org.slug), "--id", "00000000-0000-4000-8000-000000000001")).code,
    ).toBe(EXIT_CODES.notFound);
    expect((await cli("keys", "sa", "list", "--org", String(org.slug))).out).toBe("No service accounts.");
  });
});
