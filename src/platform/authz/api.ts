"use client";

/**
 * The authorization screens' client for /api/core-platform/v1/authz (004 contracts/http.md). The screens only ever see
 * labels, summaries and booleans: the routes never return policy text.
 */
import { useCallback, useEffect, useState } from "react";

import { useConsoleContext } from "../shell/console-context";
import { orgChangedMessage } from "../shell/org-changed";

export type ScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  paths?: { roles?: string; permissionSets?: string; simulator?: string; effective?: string };
  initial?: { roleId?: string; permissionSetId?: string; principal?: PrincipalRef; appId?: string };
};

export type PrincipalRef = { type: "user" | "team" | "service_account"; id: string };

export type Definition = {
  modules: {
    id: string;
    label: string;
    resourceTypes: {
      name: string;
      cedarType: string;
      label: string;
      scope: "app" | "org-or-app";
      attributes: { name: string; label: string; values?: { value: string; label: string }[] }[];
      tags: boolean;
    }[];
    actions: { id: string; label: string; description: string; resourceTypes: string[] }[];
    groups: { id: string; label: string; resourceType?: string }[];
    /** Feature 011: the events the module records. Older consoles leave it out. */
    events?: { id: string; label: string; description: string; resourceTypes: string[] }[];
  }[];
  /** Feature 012: the kinds of condition rules can carry, from extensions. Older consoles leave it out. */
  ruleKinds?: RuleKindView[];
};

export type RuleKindView = {
  kind: string;
  label: string;
  fields: { name: string; label: string; type: "attribute" | "tagKey" | "values" | "none" }[];
};

export type Directory = {
  principals: (PrincipalRef & { label: string; detail?: string })[];
  apps: { id: string; name: string }[];
};

export type ApiError = {
  status: number;
  error: string;
  message?: string;
  problems?: string[];
  missing?: { action: string; scope: string }[];
};

export class AuthzApiError extends Error {
  constructor(readonly body: ApiError) {
    super(body.message ?? body.problems?.[0] ?? body.error);
  }
}

export function useApi(apiBase = "/api/core-platform/v1") {
  const { orgId, orgName } = useConsoleContext();
  return useCallback(
    async <T>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> => {
      const response = await fetch(`${apiBase}/authz${path}`, {
        method: init.method ?? (init.json === undefined ? "GET" : "POST"),
        headers: {
          ...(init.json === undefined ? {} : { "content-type": "application/json" }),
          // Inside the console shell: the org this page was rendered for (feature 007, research R5).
          ...(orgId ? { "x-core-platform-org": orgId } : {}),
        },
        ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
        credentials: "same-origin",
      });
      if (response.status === 204) return undefined as T;
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok)
        throw new AuthzApiError({
          status: response.status,
          error: String(body.error ?? "failed"),
          ...(body as object),
          ...(body.error === "org_changed" ? { message: orgChangedMessage(orgName) } : {}),
        });
      return body as T;
    },
    [apiBase, orgId, orgName],
  );
}

/** Loads a value, with loading, error and retry states for every data view (constitution Principle VIII). */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data?: T; error?: string }>({
    status: "loading",
  });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: callers list what the load depends on.
  useEffect(() => {
    let live = true;
    setState((previous) => ({ ...previous, status: "loading" }));
    load().then(
      (data) => live && setState({ status: "ready", data }),
      (error: unknown) =>
        live && setState({ status: "error", error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((value) => value + 1) };
}

export const PRINCIPAL_LABELS: Record<PrincipalRef["type"], string> = {
  user: "User",
  team: "Team",
  service_account: "Service account",
};
