"use client";

/**
 * The shell's context for client components (feature 007, research R5): the org and App the page was rendered for.
 * Platform screens send the org with each request, so a tab left open after switching org elsewhere can't act on the
 * wrong one. When an App was opened from a link, it's recorded as the one last used, from the browser, as AppSwitcher
 * does: no server render ever changes anything (FR-010).
 */
import { createContext, type ReactNode, useContext, useEffect } from "react";

export type ConsoleContextValue = {
  orgId: string | null;
  orgName: string | null;
  appId: string | null;
  apiBase: string;
};

const ConsoleContext = createContext<ConsoleContextValue>({
  orgId: null,
  orgName: null,
  appId: null,
  apiBase: "/api/core-platform/v1",
});

export function ConsoleContextProvider(props: {
  orgId: string;
  orgName?: string;
  appId: string | null;
  lastAppId: string | null;
  apiBase?: string;
  children: ReactNode;
}) {
  const apiBase = props.apiBase ?? "/api/core-platform/v1";
  const { appId, lastAppId, orgId } = props;
  useEffect(() => {
    if (!appId || appId === lastAppId) return;
    void fetch(`${apiBase}/me/apps/${encodeURIComponent(appId)}/used`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "x-core-platform-org": orgId },
    }).catch(() => undefined);
  }, [apiBase, appId, lastAppId, orgId]);
  const orgName = props.orgName ?? null;
  return <ConsoleContext.Provider value={{ orgId, orgName, appId, apiBase }}>{props.children}</ConsoleContext.Provider>;
}

/** The shell's org and App, or nulls outside a console shell (the screens then send no org header). */
export function useConsoleContext(): ConsoleContextValue {
  return useContext(ConsoleContext);
}
