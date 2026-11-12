// @vitest-environment node
/**
 * Requests to addresses an org admin types in go only to public https addresses (code review 2026-11-11, P1 #10).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchOutboundJson,
  isPublicAddress,
  OutboundRefused,
  outboundUrlProblem,
  resolveOutboundHostsWith,
} from "../../src/server/auth/outbound.ts";
import { testConnectionSettings } from "../../src/server/security/connection-test.ts";

afterEach(() => {
  resolveOutboundHostsWith(null);
  vi.unstubAllGlobals();
});

describe("isPublicAddress", () => {
  it("refuses loopback, private, link-local, metadata, shared and reserved addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "not-an-address",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it("allows public addresses", () => {
    for (const address of ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });
});

describe("outboundUrlProblem", () => {
  it("needs https and a host that isn't plainly private", () => {
    expect(outboundUrlProblem("https://idp.example.com/.well-known/openid-configuration")).toBeNull();
    expect(outboundUrlProblem("http://idp.example.com/x")).toMatch(/https/);
    expect(outboundUrlProblem("https://169.254.169.254/latest/meta-data")).toMatch(/public/);
    expect(outboundUrlProblem("https://[::1]/x")).toMatch(/public/);
    expect(outboundUrlProblem("https://localhost/x")).toMatch(/public/);
    expect(outboundUrlProblem("https://user:pass@idp.example.com/x")).toMatch(/password/);
    expect(outboundUrlProblem("not a url")).toMatch(/isn't a URL/);
  });

  it("allows a trusted origin as it is", () => {
    expect(outboundUrlProblem("http://127.0.0.1:4444/x", ["http://127.0.0.1:4444"])).toBeNull();
    expect(outboundUrlProblem("http://127.0.0.1:5555/x", ["http://127.0.0.1:4444"])).toMatch(/https/);
  });
});

describe("fetchOutboundJson", () => {
  it("refuses a name that resolves to a private address, before any request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    resolveOutboundHostsWith(async (host) => (host === "rebound.example" ? ["93.184.216.34", "10.0.0.5"] : []));
    await expect(fetchOutboundJson("https://rebound.example/x")).rejects.toBeInstanceOf(OutboundRefused);
    await expect(fetchOutboundJson("https://nowhere.example/x")).rejects.toBeInstanceOf(OutboundRefused);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads JSON from a public address, without redirects, and refuses an answer over 1 MB", async () => {
    resolveOutboundHostsWith(async () => ["93.184.216.34"]);
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ issuer: "https://idp.example.com" }));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchOutboundJson("https://idp.example.com/x")).toEqual({ issuer: "https://idp.example.com" });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
    vi.stubGlobal("fetch", async () => new Response("x".repeat((1 << 20) + 1)));
    await expect(fetchOutboundJson("https://idp.example.com/x")).rejects.toThrow(/over 1 MB/);
  });

  it("names the failure, not the answer", async () => {
    resolveOutboundHostsWith(async () => ["93.184.216.34"]);
    vi.stubGlobal("fetch", async () => new Response("secret internal page", { status: 500 }));
    await expect(fetchOutboundJson("https://idp.example.com/x")).rejects.toThrow(/^HTTP 500$/);
    vi.stubGlobal("fetch", async () => new Response("<html>secret internal page</html>"));
    await expect(fetchOutboundJson("https://idp.example.com/x")).rejects.toThrow(/^the answer isn't JSON$/);
  });
});

describe("testing an OIDC connection", () => {
  it("refuses a discovery document or key set at a private address", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const [metadata] = await testConnectionSettings({
      protocol: "oidc",
      issuer: "https://169.254.169.254",
      discoveryEndpoint: "https://169.254.169.254/latest/meta-data/iam",
    });
    expect(metadata).toMatchObject({ ok: false, message: expect.stringMatching(/isn't a public address/) });
  });
});
