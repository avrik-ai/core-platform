import type { ReactNode } from "react";

import { AccessProvider } from "@avrik/core-platform/platform";
import { requireAccess } from "@avrik/core-platform/server";

import { authz } from "./authz";

/**
 * How a product mounts an authorization screen: the page checks its action on the server, then passes the capability
 * map for the controls the screen shows (004 contracts/screens-cli-go.md).
 */
export async function AdminPage(props: {
  action: string;
  capabilities: string[];
  returnTo: string;
  children: ReactNode;
}) {
  const access = await requireAccess(authz, { action: props.action, returnTo: props.returnTo });
  const capabilities = await access.capabilities(props.capabilities, { type: "platform::Org" });
  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
      <AccessProvider capabilities={capabilities}>{props.children}</AccessProvider>
    </main>
  );
}
