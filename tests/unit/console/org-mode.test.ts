/**
 * The installation's mode (feature 013, task T004, contracts/config.md): the option wins over CORE_PLATFORM_ORG_MODE,
 * which wins over the default, single-org. Org creation is only ever allowed in a multi-org installation.
 */
import { describe, expect, it } from "vitest";

import {
  InstallationModeError,
  orgCreationAllowed,
  orgCreationWarning,
  resolveOrgMode,
} from "../../../src/server/directory/org-mode.ts";

describe("the installation's mode", () => {
  it("defaults to single-org", () => {
    expect(resolveOrgMode(undefined, {})).toBe("single");
    expect(resolveOrgMode(undefined, { CORE_PLATFORM_ORG_MODE: "" })).toBe("single");
  });

  it("takes CORE_PLATFORM_ORG_MODE when no option is given", () => {
    expect(resolveOrgMode(undefined, { CORE_PLATFORM_ORG_MODE: "multi" })).toBe("multi");
    expect(resolveOrgMode(undefined, { CORE_PLATFORM_ORG_MODE: "single" })).toBe("single");
  });

  it("lets the option win over the variable", () => {
    expect(resolveOrgMode("single", { CORE_PLATFORM_ORG_MODE: "multi" })).toBe("single");
    expect(resolveOrgMode("multi", { CORE_PLATFORM_ORG_MODE: "single" })).toBe("multi");
  });

  it("stops on any other value, naming the variable", () => {
    expect(() => resolveOrgMode(undefined, { CORE_PLATFORM_ORG_MODE: "many" })).toThrow(InstallationModeError);
    expect(() => resolveOrgMode(undefined, { CORE_PLATFORM_ORG_MODE: "many" })).toThrow(/CORE_PLATFORM_ORG_MODE/);
    expect(() => resolveOrgMode("both" as never, {})).toThrow(/directory\.orgs\.mode/);
  });

  it("allows creating orgs only in a multi-org installation that allows it, and warns otherwise", () => {
    expect(orgCreationAllowed("multi", true)).toBe(true);
    expect(orgCreationAllowed("multi", false)).toBe(false);
    expect(orgCreationAllowed("single", true)).toBe(false);
    expect(orgCreationWarning("single", true)).toMatch(/allowCreation is ignored/);
    expect(orgCreationWarning("single", false)).toBeNull();
    expect(orgCreationWarning("multi", true)).toBeNull();
  });
});
