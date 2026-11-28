// @vitest-environment node
import { NextRequest } from "next/server";

import { describe, expect, it } from "vitest";

import { consoleProxy } from "../../../src/server/console/proxy";

// The proxy never touches the database (research R6): the internals it gets are empty.
const internals = new Proxy({} as never, {
  get(_target, property) {
    throw new Error(`The proxy read console.${String(property)}`);
  },
});
const request = (path: string, cookie?: string) =>
  new NextRequest(new URL(path, "http://localhost:3200"), cookie ? { headers: { cookie } } : {});
const SESSION = "core-platform.session_token=abc.def";

describe("the console proxy (feature 007, research R6)", () => {
  it("sends a request without a session cookie to sign-in, keeping where it was going", async () => {
    const response = await consoleProxy(internals, request("/demo/sales/notes?view=all"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("callbackURL")).toBe("/demo/sales/notes?view=all");
  });

  it("doesn't redirect the root's own address back to itself", async () => {
    const location = new URL((await consoleProxy(internals, request("/"))).headers.get("location") ?? "");
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.has("callbackURL")).toBe(false);
  });

  it.each([
    "/sign-in",
    "/sign-up",
    "/verify-email",
    "/forgot-password",
    "/reset-password",
    "/no-org",
    "/invite/token-123",
    "/api/auth/get-session",
    "/api/core-platform/v1/jwks",
    "/_next/static/chunk.js",
    "/brand/logo.svg",
    "/favicon.ico",
  ])("lets %s through without a session", async (path) => {
    const response = await consoleProxy(internals, request(path));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets a request with a session cookie through, without reading anything else", async () => {
    const response = await consoleProxy(internals, request("/demo/sales/notes", SESSION));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("sets the shell's security headers", async () => {
    const response = await consoleProxy(internals, request("/demo", SESSION));
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
  });

  it("asks browsers to keep to https only when the request came over https", async () => {
    const plain = await consoleProxy(internals, request("/demo", SESSION));
    expect(plain.headers.get("strict-transport-security")).toBeNull();
    const direct = await consoleProxy(internals, new NextRequest("https://console.example.com/demo"));
    expect(direct.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    const forwarded = new NextRequest("http://localhost:3000/demo", { headers: { "x-forwarded-proto": "https" } });
    expect((await consoleProxy(internals, forwarded)).headers.get("strict-transport-security")).not.toBeNull();
  });
});
