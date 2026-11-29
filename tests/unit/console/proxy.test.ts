// @vitest-environment node
import { NextRequest } from "next/server";

import { describe, expect, it, vi } from "vitest";

import {
  type ContentSecurityPolicySources,
  checkedSources,
  consoleProxy,
  contentSecurityPolicy,
} from "../../../src/server/console/proxy";

// The proxy never touches the database (research R6): the internals it gets hold only the policy's sources.
const withPolicy = (contentSecurityPolicy: ContentSecurityPolicySources | false) =>
  new Proxy({} as never, {
    get(_target, property) {
      if (property === "contentSecurityPolicy") return contentSecurityPolicy;
      throw new Error(`The proxy read console.${String(property)}`);
    },
  });
const internals = withPolicy({});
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

  describe("the pages' Content-Security-Policy", () => {
    const policyOf = (response: Response) => response.headers.get("content-security-policy") ?? "";
    const forwarded = (response: Response, name: string) => response.headers.get(`x-middleware-request-${name}`);

    it("lets a page run only scripts with the request's nonce, and tells Next.js and the page what it is", async () => {
      const response = await consoleProxy(internals, request("/demo/sales/notes", SESSION));
      const policy = policyOf(response);
      const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]{24})' 'strict-dynamic'/.exec(policy)?.[1];
      expect(nonce).toBeTruthy();
      expect(forwarded(response, "x-nonce")).toBe(nonce);
      expect(forwarded(response, "content-security-policy")).toBe(policy);
      for (const directive of [
        "default-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ]) {
        expect(policy).toContain(directive);
      }
      // A new nonce for every request.
      const again = policyOf(await consoleProxy(internals, request("/demo/sales/notes", SESSION)));
      expect(again).not.toBe(policy);
    });

    it("covers the sign-in pages too, and leaves API routes and files alone", async () => {
      expect(policyOf(await consoleProxy(internals, request("/sign-in")))).toContain("script-src");
      for (const path of ["/api/auth/get-session", "/_next/static/chunk.js", "/brand/logo.svg"]) {
        expect(policyOf(await consoleProxy(internals, request(path))), path).toBe("");
      }
    });

    it("never passes a nonce or policy the client sent on to a page", async () => {
      const sent = new NextRequest(new URL("/api/auth/get-session", "http://localhost:3200"), {
        headers: { "x-nonce": "theirs", "content-security-policy": "script-src *" },
      });
      const response = await consoleProxy(internals, sent);
      expect(response.headers.get("x-middleware-override-headers") ?? "").not.toContain("x-nonce");
      expect(forwarded(response, "x-nonce")).toBeNull();
    });

    it("adds a product's sources, and sends none when the product sets its own policy", async () => {
      const added = withPolicy({ connectSrc: ["https://api.example.com"], imgSrc: ["https://images.example.com"] });
      const policy = policyOf(await consoleProxy(added, request("/demo", SESSION)));
      expect(policy).toContain("connect-src 'self' https://api.example.com");
      expect(policy).toContain("img-src 'self' data: blob: https://images.example.com");
      expect(policyOf(await consoleProxy(withPolicy(false), request("/demo", SESSION)))).toBe("");
    });

    it("refuses a source that could add a directive of its own", () => {
      expect(() => checkedSources({ connectSrc: ["https://a.example; script-src *"] })).toThrow(/isn't one/);
      expect(() => checkedSources({ scriptSrc: ["https://cdn.example.com", "'sha256-abc+/='"] })).not.toThrow();
    });

    it("allows evaluated code only outside production, where Next.js needs it", () => {
      expect(contentSecurityPolicy("n")).toContain("'unsafe-eval'");
      vi.stubEnv("NODE_ENV", "production");
      try {
        expect(contentSecurityPolicy("n")).not.toContain("'unsafe-eval'");
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
