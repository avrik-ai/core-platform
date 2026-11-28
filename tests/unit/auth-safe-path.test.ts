// @vitest-environment node
/** Return paths stay on this site (feature 003, research R6; code review 2026-11-11, P1 #7 and #8). */
import { describe, expect, it } from "vitest";

import { sameOriginPath, webAddress } from "../../src/platform/auth/safe-path.ts";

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

describe("webAddress", () => {
  it("keeps paths on this site and absolute web addresses", () => {
    for (const address of [
      "/sign-in?sso=acme",
      "https://idp.example/authorize?client_id=x",
      "http://localhost:4000/a",
    ]) {
      expect(webAddress(address)).toBe(address);
    }
  });

  it("refuses addresses that would run or load on this site, and ones that leave it as a path", () => {
    for (const address of [
      "javascript:alert(1)//",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "blob:https://idp.example/1",
      "//evil.example",
      "/\\evil.example",
      "idp.example/authorize",
      "",
      null,
      undefined,
    ]) {
      expect(webAddress(address), String(address)).toBeUndefined();
    }
  });
});
