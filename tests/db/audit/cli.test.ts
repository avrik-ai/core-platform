/**
 * The audit CLI against real Postgres (008 tasks T037 and T063; FR-020, FR-022): listing and exporting an org's or the
 * installation's records with filters, the export's record, retention, and usage errors. Retention runs are covered
 * in retention.test.ts too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BOM } from "../../../src/server/audit/csv.ts";
import { parseAuditArgs, runAuditCommand } from "../../../src/tools/audit-cli.ts";
import { AUDIT_USAGE, isAuditCommand } from "../../../src/tools/audit-usage.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditWorlds, createTestAudit, DAY, HOUR, parseCsv, seed, type TestAudit } from "./helpers.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("audit CLI", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);
  const folder = mkdtempSync(join(tmpdir(), "audit-cli-"));

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  async function cli(args: string[], limits?: { exportRows?: number }) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseAuditArgs(args, { DATABASE_URL: "postgres://unused" });
    if ("error" in command) return { code: EXIT_CODES.usage, out: "", err: command.error };
    const code = await runAuditCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
      ...(limits ? { limits } : {}),
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  it("lists an org's records with filters, as text or JSON", async () => {
    const { org, owner, sales } = await worlds.org();
    const [denied] = await seed(database, [
      {
        org: org.id,
        app: sales.id,
        actorId: owner.id,
        actorLabel: String(owner.email),
        decision: "deny",
        action: "demo:project:read",
        resourceType: "demo::Project",
        resourceId: "p-1",
      },
      { org: org.id, kind: "admin_change", action: "platform:org:updated" },
      { org: org.id, at: new Date(Date.now() - 10 * DAY), kind: "admin_change", action: "platform:org:created" },
    ]);
    const text = await cli(["audit", "list", "--org", String(org.slug)]);
    expect(text.code).toBe(EXIT_CODES.ok);
    expect(text.out.split("\n")).toHaveLength(2);
    expect(text.out).toContain(`user:${owner.email}  demo:project:read  demo::Project:p-1  Sales  deny  console`);
    const json = await cli([
      "audit",
      "list",
      "--org",
      String(org.slug),
      "--decision",
      "deny",
      "--actor-type",
      "user",
      "--actor-id",
      String(owner.id),
      "--app",
      String(sales.id),
      "--json",
    ]);
    expect(JSON.parse(json.out).map((item: { id: string }) => item.id)).toEqual([denied]);
    const older = await cli([
      "audit",
      "list",
      "--org",
      String(org.slug),
      "--from",
      new Date(Date.now() - 11 * DAY).toISOString(),
      "--kind",
      "admin_change",
      "--json",
    ]);
    expect(JSON.parse(older.out)).toHaveLength(2);
    expect((await cli(["audit", "list", "--org", "no-such-org"])).code).toBe(EXIT_CODES.notFound);
  });

  it("lists and exports the installation's own records", async () => {
    const [own] = await seed(database, [
      { kind: "authentication", action: "platform:auth:sign-in-failed", details: { emailKey: "b".repeat(64) } },
    ]);
    const listed = await cli(["audit", "list", "--installation", "--kind", "authentication", "--json"]);
    const items = JSON.parse(listed.out) as { id: string; actor: { label: string } }[];
    expect(items.find((item) => item.id === own)?.actor.label).toBe("Unknown email");
    const out = join(folder, "installation.csv");
    const exported = await cli(["audit", "export", "--installation", "--kind", "authentication", "--out", out]);
    expect(exported.code).toBe(EXIT_CODES.ok);
    const csv = readFileSync(out, "utf8");
    expect(csv.startsWith(BOM)).toBe(true);
    expect(csv).not.toContain("b".repeat(64));
    expect(parseCsv(csv.slice(1)).length).toBeGreaterThanOrEqual(2);
    const [record] = await database().query<{ details: { count: number }; source: string; actor_label: string }>(
      `select details, source, actor_label from core_platform.audit_log
       where org_id is null and action = 'platform:audit:exported' order by at desc limit 1`,
    );
    expect(record).toMatchObject({ source: "cli", actor_label: "core-platform CLI" });
    expect(record?.details.count).toBe(items.length);
  });

  it("exports an org's records to a file, recorded, and refuses over the cap", async () => {
    const { org } = await worlds.org();
    await seed(database, [{ org: org.id }, { org: org.id, at: new Date(Date.now() - 3 * HOUR) }]);
    const out = join(folder, "org.csv");
    const exported = await cli(["audit", "export", "--org", String(org.slug), "--out", out]);
    expect(exported.code).toBe(EXIT_CODES.ok);
    expect(exported.out).toBe(`Exported 2 record(s) to ${out}.`);
    expect(parseCsv(readFileSync(out, "utf8").slice(1))).toHaveLength(3);
    const [record] = await database().query<{ details: { count: number } }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:audit:exported'",
      [org.id],
    );
    expect(record?.details.count).toBe(2);
    const refused = await cli(["audit", "export", "--org", String(org.slug), "--out", out], { exportRows: 1 });
    expect(refused.code).toBe(EXIT_CODES.refused);
    expect(refused.err).toContain("Narrow the date range");
  });

  it("lists and exports module events by kind and module (feature 011)", async () => {
    const { org, sales } = await worlds.org();
    const [event] = await seed(database, [
      { org: org.id, app: sales.id, kind: "module_event", action: "notes:note:export", source: "notes-worker" },
      { org: org.id, kind: "module_event", action: "billing:invoice:send" },
      { org: org.id, kind: "admin_change", action: "platform:org:updated" },
    ]);
    const text = await cli(["audit", "list", "--org", String(org.slug), "--kind", "module_event"]);
    expect(text.out.split("\n")).toHaveLength(2);
    expect(text.out).toContain("module_event:notes  system:-  notes:note:export");
    const json = await cli(["audit", "list", "--org", String(org.slug), "--module", "notes", "--json"]);
    const items = JSON.parse(json.out);
    expect(items.map((item: { id: string }) => item.id)).toEqual([event]);
    expect(items[0].module).toEqual({ id: "notes", label: "notes" });
    const out = join(folder, "events.csv");
    const exported = await cli(["audit", "export", "--org", String(org.slug), "--module", "billing", "--out", out]);
    expect(exported.code).toBe(EXIT_CODES.ok);
    expect(readFileSync(out, "utf8").trim().split("\n")).toHaveLength(2);
    expect((await cli(["audit", "list", "--org", "a", "--module", "Not A Module"])).code).toBe(EXIT_CODES.usage);
  });

  it("refuses bad usage", async () => {
    expect(isAuditCommand(["audit", "list"])).toBe(true);
    expect(AUDIT_USAGE).toContain("core-platform audit retention run");
    for (const args of [
      ["audit", "list"],
      ["audit", "list", "--org", "a", "--installation"],
      ["audit", "list", "--org", "a", "--kind", "other"],
      ["audit", "list", "--org", "a", "--decision", "maybe"],
      ["audit", "list", "--org", "a", "--actor-id", "x"],
      ["audit", "list", "--org", "a", "--limit", "0"],
      ["audit", "export", "--org", "a"],
      ["audit", "retention", "set", "--org", "a", "--days", "10"],
      ["audit", "retention", "set", "--days", "365"],
      ["audit", "retention", "run", "--org", "a"],
      ["audit", "purge"],
    ]) {
      const result = await cli(args);
      expect(result.code, args.join(" ")).toBe(EXIT_CODES.usage);
      expect(result.err, args.join(" ")).not.toBe("");
    }
    const invalid = await cli(["audit", "list", "--org", "x", "--from", "yesterday"]);
    expect(invalid.code).toBe(EXIT_CODES.usage);
    expect(invalid.err).toContain("ISO date");
  });
});
