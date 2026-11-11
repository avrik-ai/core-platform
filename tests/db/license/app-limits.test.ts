/** App limits (feature 009 task T051, research R9, FR-033, FR-034). */
import { describe, expect, it } from "vitest";

import { snapshotFor } from "../../../src/server/authz/access.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { createApp } from "../../../src/server/directory/apps.ts";
import { setModuleEnabled } from "../../../src/server/directory/modules.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { parseDirectoryArgs, runDirectoryCommand } from "../../../src/tools/directory-cli.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { code, DAY_MS, licenseWorld } from "./helpers.ts";

describe("App limits", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);
  const slug = () => `app-${Math.random().toString(36).slice(2, 9)}`;

  async function withLimit(grant: Record<string, unknown>) {
    const w = world();
    const org = await w.org();
    await make.entitlement(org.org.id, { module_id: "reports", ...grant });
    const first = await make.app(org.org.id, { slug: slug(), enabled_modules: ["notes", "reports"] });
    const second = await make.app(org.org.id, { slug: slug(), enabled_modules: ["notes"] });
    return { w, ...org, first, second };
  }
  const enable = (access: Parameters<typeof setModuleEnabled>[0], id: unknown, moduleId = "reports") =>
    setModuleEnabled(access, { id: String(id), moduleId, enabled: true });

  it("refuses turning the module on past its limit, in an App and in a new App", async () => {
    const { asOwner, second } = await withLimit({ limits: { apps: 1 } });
    expect(await code(enable(asOwner(), second.id))).toBe("app-limit");
    expect(await code(createApp(asOwner(), { name: "Third", slug: slug(), modules: ["reports"] }))).toBe("app-limit");
  });

  it("never limits free modules or creating Apps without the module", async () => {
    const { asOwner, second } = await withLimit({ limits: { apps: 1 } });
    expect(await code(enable(asOwner(), second.id, "notes"))).toBe("ok");
    expect(await code(createApp(asOwner(), { name: "Free", slug: slug(), modules: ["notes"] }))).toBe("ok");
  });

  it("refuses turning it on while read-only, and when locked with 005's refusal (FR-033)", async () => {
    const readOnly = await withLimit({ expires_at: new Date(Date.now() - 20 * DAY_MS) });
    expect(await code(enable(readOnly.asOwner(), readOnly.second.id))).toBe("module-read-only");
    expect(await code(createApp(readOnly.asOwner(), { name: "Read-only", slug: slug(), modules: ["reports"] }))).toBe(
      "module-read-only",
    );
    const locked = await withLimit({ expires_at: new Date(Date.now() - 50 * DAY_MS) });
    expect(await code(enable(locked.asOwner(), locked.second.id))).toBe("invalid");
  });

  it("applies the limit in the CLI's enable-module", async () => {
    const { org } = await withLimit({ limits: { apps: 1 } });
    const command = parseDirectoryArgs(
      ["apps", "enable-module", "--module", "reports", "--org", String(org.slug), "--all-apps"],
      { DATABASE_URL: "postgres://unused" },
    );
    if ("error" in command) throw new Error(command.error);
    const errors: string[] = [];
    const result = await runDirectoryCommand(command, {
      log: () => undefined,
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    expect(result).toBe(EXIT_CODES.refused);
    expect(errors.join(" ")).toMatch(/App limit/);
    const using = await database().query(
      "select id from core_platform.apps where org_id = $1 and enabled_modules ? 'reports'",
      [org.id],
    );
    expect(using).toHaveLength(1);
  });

  it("refuses a read-only module in the CLI's enable-module too (review of PR #9)", async () => {
    const { org } = await withLimit({ expires_at: new Date(Date.now() - 20 * DAY_MS) });
    const command = parseDirectoryArgs(
      ["apps", "enable-module", "--module", "reports", "--org", String(org.slug), "--all-apps"],
      { DATABASE_URL: "postgres://unused" },
    );
    if ("error" in command) throw new Error(command.error);
    const result = await runDirectoryCommand(command, {
      log: () => undefined,
      error: () => undefined,
      db: database().db as never,
    });
    expect(result).toBe(EXIT_CODES.refused);
    const using = await database().query(
      "select id from core_platform.apps where org_id = $1 and enabled_modules ? 'reports'",
      [org.id],
    );
    expect(using).toHaveLength(1);
  });

  it("leaves the limit intact with two concurrent enables", async () => {
    const { org, asOwner, first, second } = await withLimit({ limits: { apps: 2 } });
    const third = await make.app(org.id, { slug: slug(), enabled_modules: [] });
    const results = await Promise.all([code(enable(asOwner(), second.id)), code(enable(asOwner(), third.id))]);
    expect(results.sort()).toEqual(["app-limit", "ok"]);
    expect(first.id).toBeTruthy();
  });

  it("puts the later-enabled Apps over a lowered limit, by when the module was turned on (FR-034)", async () => {
    const { w, org, asOwner, first, second } = await withLimit({ limits: { apps: 2 } });
    await enable(asOwner(), second.id);
    // The first App turned the module on later than the second.
    await database().query(
      "update core_platform.apps set modules_enabled_at = jsonb_build_object('notes', '2020-01-01T00:00:00.000Z', 'reports', '2030-01-01T00:00:00.000Z') where id = $1",
      [first.id],
    );
    await database().query("update core_platform.entitlements set limits = '{\"apps\": 1}' where org_id = $1", [
      org.id,
    ]);
    const snapshot = await snapshotFor(authzInternalsOf(w.setup.cp.authz), String(org.id));
    expect(snapshot.bundle.licensing?.reports?.overLimitApps).toEqual([first.id]);
  });
});
