/**
 * The directory CLI against real Postgres (005 task T055): creating orgs for existing and new owners, restoring,
 * housekeeping, turning modules on across Apps, the seed, and usage errors.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { DEMO, seedDemoData } from "../../../src/db/seed.ts";
import { acceptInvitation } from "../../../src/server/directory/invitations.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { parseDirectoryArgs, runDirectoryCommand, seedModules } from "../../../src/tools/directory-cli.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, builtInRole, createTestDirectory, sessionFor, type TestDirectory, worlds } from "./helpers.ts";

describe("directory CLI", () => {
  const database = migratedDatabase();
  const { make } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  async function cli(...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseDirectoryArgs(args, { DATABASE_URL: "postgres://unused" });
    if ("error" in command) return { code: EXIT_CODES.usage, out: "", err: command.error };
    const code = await runDirectoryCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  const slug = () => `cli-${Math.random().toString(36).slice(2, 10)}`;

  it("creates an org with an existing account as Org Owner", async () => {
    const owner = await make.user();
    const address = slug();
    const result = await cli("org", "create", "--name", "Acme", "--slug", address, "--owner", String(owner.email));
    expect(result.code).toBe(EXIT_CODES.ok);
    const [row] = await database().query(
      `select a.id from core_platform.role_assignments a join core_platform.orgs o on o.id = a.org_id
       where o.slug = $1 and a.user_id = $2 and a.role_id = $3`,
      [address, owner.id, builtInRole("platform:org-owner")],
    );
    expect(row).toBeDefined();
  });

  it("creates an org for a new address with an Org Owner invitation link that works", async () => {
    const address = slug();
    const email = `new-owner-${address}@example.com`;
    const result = await cli(
      "org",
      "create",
      "--name",
      "New Co",
      "--slug",
      address,
      "--owner",
      email,
      "--base-url",
      "https://console.example.com",
    );
    expect(result.code).toBe(EXIT_CODES.ok);
    const link = result.out.split("\n").find((line) => line.startsWith("https://console.example.com/invite/"));
    expect(link).toBeDefined();
    const token = decodeURIComponent(new URL(String(link)).pathname.split("/").at(-1) ?? "");
    const person = await make.user({ email, email_verified: true });
    const accepted = await acceptInvitation(sessionFor(person), setup.directory, token);
    expect(accepted.skippedRoles).toBe(0);
    const [owner] = await database().query(
      "select 1 from core_platform.role_assignments where org_id = $1 and user_id = $2 and role_id = $3",
      [accepted.orgId, person.id, builtInRole("platform:org-owner")],
    );
    expect(owner).toBeDefined();
  });

  it("refuses a taken address", async () => {
    const owner = await make.user();
    const org = await make.org();
    const result = await cli(
      "org",
      "create",
      "--name",
      "Clash",
      "--slug",
      String(org.slug),
      "--owner",
      String(owner.email),
    );
    expect(result.code).toBe(EXIT_CODES.refused);
  });

  it("restores a deleted org, even past its 30 days, and records finalized deletions once", async () => {
    const org = await make.org();
    await database().query(
      "update core_platform.orgs set removed_at = now() - interval '40 days', restorable_until = now() - interval '10 days' where id = $1",
      [org.id],
    );
    expect((await cli("org", "housekeeping")).code).toBe(EXIT_CODES.ok);
    expect((await cli("org", "housekeeping")).code).toBe(EXIT_CODES.ok);
    expect(
      (await auditActions(database, org.id)).filter((action) => action === "platform:org:deletion-finalized"),
    ).toHaveLength(1);
    expect((await cli("org", "restore", "--slug", String(org.slug))).code).toBe(EXIT_CODES.ok);
    const [row] = await database().query("select removed_at from core_platform.orgs where id = $1", [org.id]);
    expect(row?.removed_at).toBeNull();
    expect(await auditActions(database, org.id)).toContain("platform:org:restored");
  });

  it("turns a module on in every App, keeping settings, and reports missing orgs and modules", async () => {
    const org = await make.org();
    const one = await make.app(org.id, { enabled_modules: [] });
    const two = await make.app(org.id, { enabled_modules: ["demo"] });
    const result = await cli("apps", "enable-module", "--module", "demo", "--org", String(org.slug), "--all-apps");
    expect(result.code).toBe(EXIT_CODES.ok);
    expect(result.out).toContain("1 App(s)");
    const rows = await database().query("select enabled_modules from core_platform.apps where id in ($1, $2)", [
      one.id,
      two.id,
    ]);
    expect(rows.map((row) => row.enabled_modules)).toEqual([["demo"], ["demo"]]);
    expect((await cli("apps", "enable-module", "--module", "demo", "--org", "missing-org", "--all-apps")).code).toBe(
      EXIT_CODES.notFound,
    );
    expect((await cli("apps", "enable-module", "--module", "nope", "--all-orgs", "--all-apps")).code).toBe(
      EXIT_CODES.notFound,
    );
  });

  it("turns every installed module on in the demo App when seeding", async () => {
    await seedDemoData(database().db as never, { env: { CORE_PLATFORM_ALLOW_SEED: "true" } });
    await database().query("update core_platform.apps set enabled_modules = '[]' where id = $1", [DEMO.appId]);
    expect(await seedModules(database().db as never)).toBeGreaterThan(0);
    const [row] = await database().query("select enabled_modules from core_platform.apps where id = $1", [DEMO.appId]);
    expect(row?.enabled_modules).toEqual(expect.arrayContaining(["demo", "paid"]));
  });

  it("refuses bad usage with exit 2", async () => {
    expect((await cli("org", "create", "--name", "x")).code).toBe(EXIT_CODES.usage);
    expect((await cli("org", "restore", "--slug", "a", "--id", "b")).code).toBe(EXIT_CODES.usage);
    expect((await cli("apps", "enable-module", "--module", "demo", "--all-apps")).code).toBe(EXIT_CODES.usage);
    expect((await cli("org", "frobnicate")).code).toBe(EXIT_CODES.usage);
  });
});
