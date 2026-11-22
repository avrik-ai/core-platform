"use client";

import { useState } from "react";

import { CloudAccountSelect } from "@avrik-ai/core-platform/platform";
import { Button } from "@avrik-ai/core-platform/ui";

/**
 * How a product uses cloud accounts (006 US3): pick one of the accounts available in the App, then ask the product's
 * server for work in it. The demo's server gets temporary access and shows only when it expires.
 */
export function DemoCloudDeploy(props: { appId: string }) {
  const [accountId, setAccountId] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  async function deploy() {
    setResult(null);
    const response = await fetch(`/api/demo/cloud-deploy?app=${encodeURIComponent(props.appId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId }),
    });
    const body = (await response.json()) as { expiresAt?: string; providerAccountId?: string; error?: string };
    setResult(
      response.ok
        ? `Access to AWS account ${body.providerAccountId} expires at ${new Date(body.expiresAt ?? "").toISOString()}.`
        : body.error === "unavailable"
          ? "The account isn't working right now."
          : "That account isn't available.",
    );
  }
  return (
    <div className="flex max-w-md flex-col gap-3">
      <CloudAccountSelect
        id="demo-cloud-account"
        aria-label="Cloud account to deploy to"
        action="demo:cloudaccount:deploy"
        appId={props.appId}
        value={accountId}
        onChange={setAccountId}
      />
      <Button type="button" onClick={deploy} disabled={!accountId}>
        Request access
      </Button>
      {result ? (
        <p role="status" className="text-sm">
          {result}
        </p>
      ) : null}
    </div>
  );
}
