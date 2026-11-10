/**
 * The authorization CLI against real Postgres (004 tasks T033, T051, T058, FR-028, FR-038).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { DEMO, seedDemoData } from "../../../src/db/seed.ts";
import { parseAuthzArgs, runAuthzCommand, seedAuthorization } from "../../../src/tools/authz-cli.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, demoRule, storeSet, worlds } from "./helpers.ts";

describe("authz CLI", () => {
  const database = migratedDatabase();
  const { make } = worlds(database);
  beforeAll(async () => {
    // Module roles come from a console's sync; the CLI itself only knows the platform's.
    await createTestAuthz(database()).authz.syncBuiltIns();
  });

  async function cli(...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseAuthzArgs(["authz", ...args], { DATABASE_URL: "postgres://unused" });
    if ("error" in command) throw new Error(command.error);
    const code = await runAuthzCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  async function org() {
    const row = await make.org();
    const user = await make.user();
    await make.orgMember(row.id, user.id);
    const app = await make.app(row.id);
    return { org: row, user, app };
  }

  it("assigns built-in roles without the granting limit, audited as the CLI", async () => {
    const { org: o, user, app } = await org();
    expect(
      (await cli("role", "assign", "--org", String(o.slug), "--user", String(user.email), "--role", "Org Owner")).code,
    ).toBe(EXIT_CODES.ok);
    expect(
      (
        await cli(
          "role",
          "assign",
          "--org",
          String(o.slug),
          "--user",
          String(user.email),
          "--role",
          "Demo Viewer",
          "--app",
          String(app.slug),
        )
      ).code,
    ).toBe(EXIT_CODES.ok);
    const listed = await cli("role", "list", "--org", String(o.slug));
    expect(listed.out).toContain("Org Owner\tuser:");
    expect(listed.out).toContain("Demo Viewer\tuser:");
    const audit = await database().query(
      "select source, actor_type from core_platform.audit_log where org_id = $1 and kind = 'admin_change'",
      [o.id],
    );
    expect(audit).toEqual([
      { source: "cli", actor_type: "system" },
      { source: "cli", actor_type: "system" },
    ]);
  });

  it("refuses removing the last Org Owner, and reports unknown records as not found", async () => {
    const { org: o, user } = await org();
    await cli("role", "assign", "--org", String(o.slug), "--user", String(user.email), "--role", "Org Owner");
    const refused = await cli(
      "role",
      "unassign",
      "--org",
      String(o.slug),
      "--user",
      String(user.email),
      "--role",
      "Org Owner",
    );
    expect(refused.code).toBe(EXIT_CODES.refused);
    expect(refused.err).toContain("no Org Owner");
    expect(
      (await cli("role", "assign", "--org", "no-such-org", "--user", String(user.email), "--role", "Org Owner")).code,
    ).toBe(EXIT_CODES.notFound);
    expect(
      (await cli("role", "assign", "--org", String(o.slug), "--user", "nobody@example.com", "--role", "Org Owner"))
        .code,
    ).toBe(EXIT_CODES.notFound);
    expect(
      (await cli("role", "assign", "--org", String(o.slug), "--user", String(user.email), "--role", "No Such Role"))
        .code,
    ).toBe(EXIT_CODES.notFound);
  });

  it("shows generated Cedar only through policies show (FR-028)", async () => {
    const { org: o } = await org();
    const setup = createTestAuthz(database());
    await storeSet(database, setup.authz, o.id, { name: "Read projects", rules: [demoRule()] });
    const shown = await cli("policies", "show", "--org", String(o.slug), "--permission-set", "Read projects");
    expect(shown.code).toBe(EXIT_CODES.ok);
    expect(shown.out).toContain("permit (");
    expect(shown.out).toContain('action in platform::Action::"demo:project:read"');
    expect((await cli("policies", "show", "--org", String(o.slug), "--permission-set", "Org Owner")).out).toContain(
      "(built-in)",
    );
    expect(
      (await cli("policies", "show", "--org", String(o.slug), "--permission-set", "Read projects", "--version", "9"))
        .code,
    ).toBe(EXIT_CODES.notFound);
  });

  it("creates, lists and revokes backend credentials", async () => {
    const created = await cli("backend-key", "create", "--name", `Compliance backend ${Date.now()}`);
    expect(created.code).toBe(EXIT_CODES.ok);
    expect(created.out).toMatch(/acb_[a-z0-9]{8}_[A-Za-z0-9]{32}/);
    const id = /credential ([0-9a-f-]{36})/.exec(created.out)?.[1] as string;
    const [stored] = await database().query("select key_hash from core_platform.backend_credentials where id = $1", [
      id,
    ]);
    expect(created.out).not.toContain(String(stored?.key_hash));
    expect((await cli("backend-key", "list")).out).toContain(`${id}\t`);
    expect((await cli("backend-key", "revoke", "--id", id)).code).toBe(EXIT_CODES.ok);
    expect((await cli("backend-key", "revoke", "--id", id)).code).toBe(EXIT_CODES.notFound);
  });

  it("gives the seeded admin Org Owner, once (FR-038)", async () => {
    await seedDemoData(database().db as never, { env: { CORE_PLATFORM_ALLOW_SEED: "true" } });
    expect(await seedAuthorization(database().db as never)).toBe("assigned");
    expect(await seedAuthorization(database().db as never)).toBe("present");
    const rows = await database().query(
      "select count(*)::int as n from core_platform.role_assignments where org_id = $1 and role_id = $2",
      [DEMO.orgId, builtInRole("platform:org-owner")],
    );
    expect(rows[0]?.n).toBe(1);
  });
});
