/**
 * The startup hook (feature 007, task T029, research R12): cp.start() records the console's modules in the registry,
 * never removes another console's, never replaces a newer version, survives a database outage, and warns about
 * addresses the console shadows.
 */
import { describe, expect, it, vi } from "vitest";

import { defineModule } from "../../../src/platform/module/define-module.ts";
import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { startConsole } from "../../../src/server/console/start.ts";
import { authorizationFor, fakeModule } from "../../unit/console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestConsole, worlds } from "./helpers.ts";

const registry = async (database: ReturnType<ReturnType<typeof migratedDatabase>>) =>
  Object.fromEntries(
    (
      await database.query<{ module_id: string; version: string }>(
        "select module_id, version from core_platform.module_registry order by module_id",
      )
    ).map((row) => [row.module_id, row.version]),
  );

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("cp.start()", () => {
  const database = migratedDatabase();
  const { make } = worlds(database);

  it("records the console's modules and versions, and keeps another console's", async () => {
    const first = createTestConsole(database());
    await startConsole(consoleInternalsOf(first.cp), log());
    expect(await registry(database())).toMatchObject({ notes: "1.0.0", reports: "1.0.0" });

    const tasks = defineModule(fakeModule("tasks"));
    const second = createTestConsole(database(), [tasks]);
    await startConsole(consoleInternalsOf(second.cp), log());
    expect(await registry(database())).toMatchObject({ notes: "1.0.0", reports: "1.0.0", tasks: "1.0.0" });
  });

  it("never replaces a newer version, and warns", async () => {
    const newer = defineModule(
      fakeModule("versioned", { authorization: authorizationFor("versioned", { version: "2.0.0" }) }),
    );
    const older = defineModule(
      fakeModule("versioned", { authorization: authorizationFor("versioned", { version: "1.5.0" }) }),
    );
    await startConsole(consoleInternalsOf(createTestConsole(database(), [newer]).cp), log());
    const warnings = log();
    await startConsole(consoleInternalsOf(createTestConsole(database(), [older]).cp), warnings);
    expect((await registry(database())).versioned).toBe("2.0.0");
    expect(warnings.warn).toHaveBeenCalledWith(expect.stringMatching(/versioned.*1\.5\.0.*2\.0\.0/));
  });

  it("logs and returns when the database can't be reached", async () => {
    const { createConsole } = await import("../../../src/server/console/create-console.ts");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pg = (await import("pg")).default;
    const { load } = await import("../../unit/console/helpers.ts");
    const { defineBrand } = await import("../../../src/ui/brand/define-brand.ts");
    const { consoleMailer } = await import("../../../src/server/auth/mailer.ts");
    const offline = createConsole({
      brand: defineBrand({ name: "Offline" }),
      landing: load,
      modules: [defineModule(fakeModule("offline"))],
      database: drizzle(new pg.Pool({ connectionString: "postgres://postgres:postgres@127.0.0.1:1/none" })) as never,
      auth: {
        baseURL: "http://localhost:3200",
        secret: "a-secret-that-is-at-least-32-characters",
        mailer: consoleMailer(),
      },
    });
    const errors = log();
    await expect(startConsole(consoleInternalsOf(offline), errors)).resolves.toBeUndefined();
    expect(errors.error).toHaveBeenCalled();
  });

  it("warns about orgs and Apps whose addresses the console reserves", async () => {
    const org = await make.org({ slug: "api" });
    await make.app(org.id, { slug: "admin" });
    const warnings = log();
    await startConsole(consoleInternalsOf(createTestConsole(database()).cp), warnings);
    const messages = warnings.warn.mock.calls.map((call) => String(call[0]));
    expect(messages.some((message) => message.includes('"api"'))).toBe(true);
    expect(messages.some((message) => message.includes('"admin"'))).toBe(true);
  });
});
