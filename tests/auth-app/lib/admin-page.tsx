import type { ReactNode } from "react";

import { AccessProvider } from "@avrik-ai/core-platform/platform";
import { getAccess, type ResourceRef, requireAccess, requireSession } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../components/console-header";
import { authz } from "./authz";

/**
 * How a product mounts a platform screen: the page checks its action on the server, then passes the capability map
 * for the controls the screen shows (004 contracts/screens-cli-go.md, 005 contracts/screens-cli.md). Without an action,
 * the page only needs a session in the org, because the screen's list is checked item by item on the server.
 */
export async function AdminPage(props: {
  action?: string;
  /** What the action and capabilities are checked against. Defaults to the current org. */
  at?: ResourceRef;
  appId?: string;
  capabilities: string[];
  returnTo: string;
  children: ReactNode;
}) {
  const at = props.at ?? { type: "platform::Org" };
  const access = props.action
    ? await requireAccess(authz, {
        action: props.action,
        resource: at,
        returnTo: props.returnTo,
        ...(props.appId ? { appId: props.appId } : {}),
      })
    : await requireSession(authz.auth, { requireOrg: true, returnTo: props.returnTo }).then(() => getAccess(authz));
  const capabilities = await access.capabilities(props.capabilities, at);
  return (
    <>
      <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} />
      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
        <AccessProvider capabilities={capabilities}>{props.children}</AccessProvider>
      </main>
    </>
  );
}
