/**
 * useConsoleFetch (feature 013, task T027, FR-013, FR-020): requests from a console page name the page's org with
 * `x-core-platform-org`, so extension and product screens act in the org of their address; outside a console shell
 * they name none.
 */

import type { ReactNode } from "react";

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConsoleContextProvider, useConsoleFetch } from "../../../src/platform/shell/console-context";

const ORG = "0190d1a0-0000-7000-8000-000000000013";

describe("useConsoleFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch() {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response("{}");
      }),
    );
    return calls;
  }

  const inShell = ({ children }: { children: ReactNode }) => (
    <ConsoleContextProvider orgId={ORG} appId={null} lastAppId={null} lastOrgId={ORG}>
      {children}
    </ConsoleContextProvider>
  );

  it("sends the page's org and same-origin credentials, keeping the caller's headers", async () => {
    const calls = stubFetch();
    const { result } = renderHook(() => useConsoleFetch(), { wrapper: inShell });
    await result.current("/api/core-platform/v1/org/sso/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const call = calls.find((entry) => entry.url.endsWith("/org/sso/providers"));
    const headers = new Headers(call?.init.headers);
    expect(headers.get("x-core-platform-org")).toBe(ORG);
    expect(headers.get("content-type")).toBe("application/json");
    expect(call?.init.credentials).toBe("same-origin");
    expect(call?.init.method).toBe("POST");
  });

  it("lets the caller name an org itself", async () => {
    const calls = stubFetch();
    const { result } = renderHook(() => useConsoleFetch(), { wrapper: inShell });
    await result.current("/api/x", { headers: { "x-core-platform-org": "other" } });
    expect(new Headers(calls.at(-1)?.init.headers).get("x-core-platform-org")).toBe("other");
  });

  it("names no org outside a console shell", async () => {
    const calls = stubFetch();
    const { result } = renderHook(() => useConsoleFetch());
    await result.current("/api/x");
    expect(new Headers(calls.at(-1)?.init.headers).has("x-core-platform-org")).toBe(false);
  });

  it("records the page's org as last used when the session used another", async () => {
    const calls = stubFetch();
    renderHook(() => useConsoleFetch(), {
      wrapper: ({ children }) => (
        <ConsoleContextProvider
          orgId={ORG}
          appId={null}
          lastAppId={null}
          lastOrgId="0190d1a0-0000-7000-8000-0000000000aa"
        >
          {children}
        </ConsoleContextProvider>
      ),
    });
    await vi.waitFor(() => expect(calls.some((call) => call.url === "/api/auth/core-platform/switch-org")).toBe(true));
    const recorded = calls.find((call) => call.url === "/api/auth/core-platform/switch-org");
    expect(JSON.parse(String(recorded?.init.body))).toEqual({ orgId: ORG });
  });
});
