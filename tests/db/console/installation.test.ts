/**
 * Recording the installation's mode (feature 013, tasks T007 and T008, FR-021): `cp.start()` writes the mode it runs
 * in to installation_settings, for the operator CLI, and logs it; a later start in the other mode replaces it.
 */
import { describe, expect, it, vi } from "vitest";

import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { startConsole } from "../../../src/server/console/start.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestConsole } from "./helpers.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("the installation's recorded mode", () => {
  const database = migratedDatabase();
  const recorded = async () =>
    (
      await database().query<{ org_mode: string | null; org_mode_recorded_at: Date | null }>(
        "select org_mode, org_mode_recorded_at from core_platform.installation_settings",
      )
    )[0];

  it("is written at start, logged, and replaced by a start in the other mode", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await startConsole(consoleInternalsOf(createTestConsole(database(), undefined, { orgMode: "single" }).cp), log);
    expect(await recorded()).toMatchObject({ org_mode: "single" });
    expect(log.info).toHaveBeenCalledWith("[core-platform] single-org installation.");
    await startConsole(consoleInternalsOf(createTestConsole(database(), undefined, { orgMode: "multi" }).cp), log);
    expect(await recorded()).toMatchObject({ org_mode: "multi" });
    expect((await recorded())?.org_mode_recorded_at).toBeInstanceOf(Date);
    expect(log.info).toHaveBeenCalledWith("[core-platform] multi-org installation.");
    expect(log.error).not.toHaveBeenCalled();
  });

  // Nothing checks protection again after startup, so a production console that couldn't check doesn't serve.
  it("doesn't start in production when the installation's protection can't be checked", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const internals = consoleInternalsOf(createTestConsole(database()).cp);
    const failing = {
      ...internals,
      trust: {
        ...internals.trust,
        keys: async () => {
          throw new Error("connection refused");
        },
      },
    } as typeof internals;
    await startConsole(failing, log);
    expect(log.error).toHaveBeenCalledTimes(1);
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(startConsole(failing, log)).rejects.toThrow(/isn't starting: connection refused/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // What an instance has seen is how it notices a database put back from an older copy, so it must be able to keep it.
  it("doesn't start in production when the state folder can't be written", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const internals = consoleInternalsOf(createTestConsole(database()).cp);
    const folder = mkdtempSync(join(tmpdir(), "cp-state-"));
    // A file where the folder should be: nothing can be created under it.
    writeFileSync(join(folder, "blocked"), "");
    vi.stubEnv("CORE_PLATFORM_STATE_DIR", join(folder, "blocked", "state"));
    try {
      await startConsole(internals, log);
      vi.stubEnv("NODE_ENV", "production");
      await expect(startConsole(internals, log)).rejects.toThrow(/state folder .* can't be written/);
      vi.stubEnv("CORE_PLATFORM_STATE_DIR", join(folder, "state"));
      await startConsole(internals, log);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("follows CORE_PLATFORM_ORG_MODE when the console doesn't choose", () => {
    expect(createTestConsole(database()).cp.orgMode).toBe("multi");
  });
});
