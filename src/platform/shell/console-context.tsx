"use client";

/**
 * The shell's context for client components (feature 007, research R5): the org and App the page was rendered for.
 * Requests from the page name its org with `x-core-platform-org` (useConsoleFetch), which chooses the org they act in,
 * so two tabs in two orgs each act in their own (feature 013, research R4). When an org or App was opened from a link,
 * it's recorded as the one last used, from the browser: no server render ever changes anything (FR-010).
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect } from "react";

export type ConsoleContextValue = {
  /** Feature 013: "single" never shows the org; "multi" addresses each org as /<org>/…. */
  orgMode: "single" | "multi";
  orgId: string | null;
  orgName: string | null;
  appId: string | null;
  apiBase: string;
};

const ConsoleContext = createContext<ConsoleContextValue>({
  orgMode: "multi",
  orgId: null,
  orgName: null,
  appId: null,
  apiBase: "/api/core-platform/v1",
});

export function ConsoleContextProvider(props: {
  orgId: string;
  orgName?: string;
  orgMode?: "single" | "multi";
  appId: string | null;
  lastAppId: string | null;
  /** The session's last-used org before this page; when it's another org, this page's org is recorded. */
  lastOrgId?: string | null;
  apiBase?: string;
  authBase?: string;
  children: ReactNode;
}) {
  const apiBase = props.apiBase ?? "/api/core-platform/v1";
  const { appId, lastAppId, orgId } = props;
  const lastOrgId = props.lastOrgId ?? orgId;
  const authBase = props.authBase ?? "/api/auth";
  useEffect(() => {
    if (!orgId || orgId === lastOrgId) return;
    // Where the person lands next time with no org in the address (feature 013, FR-014).
    void fetch(`${authBase}/core-platform/switch-org`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId }),
    }).catch(() => undefined);
  }, [authBase, lastOrgId, orgId]);
  useEffect(() => {
    if (!appId || appId === lastAppId) return;
    void fetch(`${apiBase}/me/apps/${encodeURIComponent(appId)}/used`, {
      method: "POST",
      credentials: "same-origin",
      headers: { [ORG_HEADER]: orgId },
    }).catch(() => undefined);
  }, [apiBase, appId, lastAppId, orgId]);
  const orgName = props.orgName ?? null;
  const orgMode = props.orgMode ?? "multi";
  return (
    <ConsoleContext.Provider value={{ orgMode, orgId, orgName, appId, apiBase }}>
      {props.children}
    </ConsoleContext.Provider>
  );
}

/** The shell's org and App, or nulls outside a console shell (the screens then send no org header). */
export function useConsoleContext(): ConsoleContextValue {
  return useContext(ConsoleContext);
}

/** The header a page's requests name its org with (feature 013, research R4). */
export const ORG_HEADER = "x-core-platform-org";

/**
 * `fetch` for client components on console pages, such as extension and product screens: it sends the page's org with
 * `x-core-platform-org`, so the request acts in the org of the page's address even when another tab uses another org
 * (feature 013, FR-013, FR-020), and same-origin credentials. Outside a console shell it sends no org, and the request
 * acts in the person's last-used org.
 */
export function useConsoleFetch(): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const { orgId } = useContext(ConsoleContext);
  return useCallback(
    (input: string | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (orgId && !headers.has(ORG_HEADER)) headers.set(ORG_HEADER, orgId);
      return fetch(input, { credentials: "same-origin", ...init, headers });
    },
    [orgId],
  );
}
