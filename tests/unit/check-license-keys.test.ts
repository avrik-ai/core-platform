// @vitest-environment node
/** The release guard for license keys (feature 009 task T080). */
import { describe, expect, it } from "vitest";

import { licenseKeysProblem } from "../../scripts/check-license-keys.ts";

describe("check-license-keys", () => {
  it("fails a release with no Avrik key", () => {
    expect(licenseKeysProblem({ keys: [], version: "1.4.0" })).toMatch(/no Avrik public key/);
  });
  it("allows prereleases and releases with a key", () => {
    expect(licenseKeysProblem({ keys: [], version: "1.4.0-next.1" })).toBeNull();
    expect(licenseKeysProblem({ keys: [{ kid: "avrik-2026" }], version: "1.4.0" })).toBeNull();
  });
});
