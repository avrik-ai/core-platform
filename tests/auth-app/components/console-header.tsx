"use client";

import { usePathname } from "next/navigation";

import { AppSwitcher, OrgSwitcher } from "@avrik-ai/core-platform/platform";

/** The test app's header: both switchers, as feature 007's shell will place them (005 US3). */
export function ConsoleHeader(props: { canCreateOrgs: boolean }) {
  const path = usePathname();
  const currentAppId = path.match(/^\/demo\/([^/]+)/)?.[1] ?? null;
  return (
    <header className="flex items-center gap-2 border-b px-6 py-2">
      <OrgSwitcher {...(props.canCreateOrgs ? { createHref: "/orgs/new" } : {})} />
      <AppSwitcher currentAppId={currentAppId} hrefFor={(app) => `/demo/${app.id}`} manageHref="/admin/org/apps" />
      <nav className="ml-auto flex gap-3 text-sm" aria-label="Admin">
        <a href="/admin/org/users">Members</a>
        <a href="/admin/org/teams">Teams</a>
        <a href="/admin/org/apps">Apps</a>
        <a href="/settings/profile">Settings</a>
      </nav>
    </header>
  );
}
