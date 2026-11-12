// @vitest-environment node
/** Return paths stay on this site (feature 003, research R6; code review 2026-11-11, P1 #7 and #8). */
import { describe, expect, it } from "vitest";

import { sameOriginPath } from "../../src/platform/auth/safe-path.ts";

describe("sameOriginPath", () => {
  it("keeps paths on this site, with their query and fragment", () => {
    for (const path of ["/", "/apps", "/acme/admin?tab=keys#top", "/a/../b", "/%2F%2Fencoded"]) {
      expect(sameOriginPath(path)).toBe(path);
    }
  });

  it("refuses anything a browser would take to another site", () => {
    for (const path of [
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r//evil.example",
      "/.//evil.example",
      "/%2e//evil.example",
      "/a/..//evil.example",
      "/x/%2e%2e//evil.example",
      "\t//evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "evil.example",
      "",
      null,
      undefined,
    ]) {
      expect(sameOriginPath(path), JSON.stringify(path)).toBeUndefined();
    }
  });

  it("agrees with the browser: what it keeps resolves to this origin", () => {
    const origin = "https://console.example.com";
    for (const path of ["/x", "/x//y", "/x?next=//evil.example"]) {
      expect(new URL(sameOriginPath(path) as string, origin).origin).toBe(origin);
    }
  });
});
