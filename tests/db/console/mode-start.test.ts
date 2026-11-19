/**
 * Starting in a mode (feature 013, tasks T036, T040 and T041, FR-003, FR-004, research R2): start refuses a single-org
 * installation with more than one org, naming how many, and doesn't count removed ones; with no org, every page shows
 * the setup page until an operator creates it.
 */
import { describe, expect, it, vi } from "vitest";

import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { startConsole } from "../../../src/server/console/start.ts";
import { InstallationModeError } from "../../../src/server/directory/org-mode.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestConsole, resolveAs } from "./helpers.ts";

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("starting a single-org installation", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("shows the setup page on every page, sign-in included, until the org exists", async () => {
    const setup = createTestConsole(database(), undefined, { orgMode: "single" });
    await startConsole(consoleInternalsOf(setup.cp), log());
    for (const path of ["/", "/admin/general", "/sales/home", "/sign-in", "/sign-up"]) {
      expect(await resolveAs(setup, null, path), path).toEqual({ outcome: "setup" });
    }
    await make.org({ slug: "created" });
    expect((await resolveAs(setup, null, "/sign-in")).outcome).toBe("identity");
    expect((await resolveAs(setup, null, "/admin/general")).outcome).toBe("redirect");
  });

  it("refuses more than one org that isn't removed, naming how many", async () => {
    await make.org({ slug: "second" });
    const setup = createTestConsole(database(), undefined, { orgMode: "single" });
    const refused = startConsole(consoleInternalsOf(setup.cp), log());
    await expect(refused).rejects.toThrow(InstallationModeError);
    await expect(startConsole(consoleInternalsOf(setup.cp), log())).rejects.toThrow(/has 2 orgs/);
  });

  it("doesn't count a removed org", async () => {
    await database().query("update core_platform.orgs set removed_at = now() where slug = 'second'");
    const setup = createTestConsole(database(), undefined, { orgMode: "single" });
    await expect(startConsole(consoleInternalsOf(setup.cp), log())).resolves.toBeUndefined();
  });

  it("starts multi-org with any number of orgs", async () => {
    await make.org();
    await make.org();
    const setup = createTestConsole(database(), undefined, { orgMode: "multi" });
    await expect(startConsole(consoleInternalsOf(setup.cp), log())).resolves.toBeUndefined();
  });
});
