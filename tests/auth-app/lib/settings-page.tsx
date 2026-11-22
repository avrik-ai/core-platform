import type { ReactNode } from "react";

import { requireSession } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../components/console-header";
import { auth } from "./auth";
import "./directory";

const LINKS = [
  ["/settings/profile", "Profile"],
  ["/settings/preferences", "Preferences"],
  ["/settings/security", "Account security"],
  ["/settings/tokens", "Personal API tokens"],
  ["/settings/access", "My access"],
  ["/settings/organization", "Organization"],
] as const;

/** How a product mounts the person's own Settings screens: a session is enough (005 contracts/screens-cli.md). */
export async function SettingsPage(props: { path: string; requireOrg?: boolean; children: ReactNode }) {
  const identity = await requireSession(auth, { returnTo: props.path, requireOrg: props.requireOrg ?? false });
  return (
    <>
      {identity.orgId ? <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} /> : null}
      <main className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
        <nav aria-label="Settings" className="flex flex-wrap gap-3 text-sm">
          {LINKS.map(([href, label]) => (
            <a key={href} href={href} aria-current={href === props.path ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <p className="text-muted-foreground text-sm" data-testid="identity">
          {identity.principal.type === "user" ? identity.principal.email : ""}
        </p>
        {props.children}
      </main>
    </>
  );
}
