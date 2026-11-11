"use client";

/**
 * The switch step (feature 007, research R5): an address names another of the person's orgs, so the browser switches
 * through feature 003's same-origin POST, then reloads the page. No server render changes the session, because
 * Next.js can prefetch whole routes and links can be opened by previews.
 */
import { useEffect, useState } from "react";

import { useRouter } from "next/navigation";

import { Spinner } from "../../ui/index";

export function SwitchingOrg(props: { orgId: string; orgName: string; returnTo: string; authBasePath?: string }) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const { authBasePath, orgId, returnTo } = props;
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await fetch(`${authBasePath ?? "/api/auth"}/core-platform/switch-org`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgId }),
      }).catch(() => null);
      if (cancelled) return;
      if (response?.ok) {
        router.replace(returnTo);
        router.refresh();
        return;
      }
      const body = (await response?.json().catch(() => ({}))) as { code?: string; ssoUrl?: string } | undefined;
      if (body?.code === "SSO_REQUIRED" && body.ssoUrl) window.location.assign(body.ssoUrl);
      else setFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [authBasePath, orgId, returnTo, router]);
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
        {failed ? (
          "That organization isn't available."
        ) : (
          <>
            <Spinner /> Switching to {props.orgName}…
          </>
        )}
      </p>
    </main>
  );
}
