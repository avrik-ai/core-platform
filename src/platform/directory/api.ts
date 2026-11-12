"use client";

/**
 * The directory screens' client for /api/core-platform/v1 (005 contracts/http.md). Every call is checked again on the
 * server; the screens only follow the page's capability map for convenience.
 */
import { useCallback } from "react";

import { useConsoleContext } from "../shell/console-context";
import { orgChangedMessage } from "../shell/org-changed";

export type DirectoryScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  /** Links between screens; defaults are the design doc's routes. */
  paths?: {
    members?: string;
    teams?: string;
    apps?: string;
    /** A path template with "{id}" or "{slug}", such as "/apps/{id}/settings". Strings, so server pages can pass it. */
    appSettings?: string;
    roles?: string;
    signIn?: string;
    signUp?: string;
    home?: string;
    settings?: string;
  };
};

export type FieldProblem = { path: string; message: string };

export type DirectoryApiError = {
  status: number;
  error: string;
  message?: string;
  problems?: string[];
  fields?: FieldProblem[];
  field?: string;
};

export class DirectoryError extends Error {
  constructor(readonly body: DirectoryApiError) {
    super(body.message ?? body.problems?.[0] ?? describeStatus(body));
  }
}

function describeStatus(body: DirectoryApiError): string {
  if (body.status === 404) return "That isn't available, or it no longer exists.";
  if (body.status === 401) return "Your session has ended. Sign in again.";
  return "That couldn't be done. Try again.";
}

/** The plain-language messages an error carries, for a Problems alert. */
export function messagesOf(error: unknown): string[] {
  if (error instanceof DirectoryError) {
    return error.body.problems?.length ? error.body.problems : [error.message];
  }
  return [error instanceof Error ? error.message : String(error)];
}

export function useDirectoryApi(apiBase = "/api/core-platform/v1") {
  const { orgId, orgName } = useConsoleContext();
  return useCallback(
    async <T>(
      path: string,
      init: {
        method?: string;
        json?: unknown;
        body?: BodyInit;
        contentType?: string;
        headers?: Record<string, string>;
      } = {},
    ): Promise<T> => {
      const hasJson = init.json !== undefined;
      const response = await fetch(`${apiBase}${path}`, {
        method: init.method ?? (hasJson || init.body ? "POST" : "GET"),
        headers: {
          ...(hasJson ? { "content-type": "application/json" } : {}),
          ...(init.contentType ? { "content-type": init.contentType } : {}),
          // Inside the console shell: the org this page was rendered for (feature 007, research R5).
          ...(orgId ? { "x-core-platform-org": orgId } : {}),
          ...init.headers,
        },
        ...(hasJson ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body } : {}),
        credentials: "same-origin",
      });
      if (response.status === 204) return undefined as T;
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        throw new DirectoryError({
          status: response.status,
          error: String(body.error ?? "failed"),
          ...(body as object),
          ...(body.error === "org_changed" ? { message: orgChangedMessage(orgName) } : {}),
        });
      }
      return body as T;
    },
    [apiBase, orgId, orgName],
  );
}

export const query = (values: Record<string, string | number | null | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
};

export const formatDate = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Never";

export type DirectoryApi = ReturnType<typeof useDirectoryApi>;

/** The most rows a list screen loads. Beyond it, the screen says it shows only the first ones. */
export const LIST_CAP = 1000;

/**
 * Every page of a list endpoint, following `next`, up to `cap` items. The screens' tables sort and filter in the
 * browser, so they need the whole list rather than its first page (code review 2026-11-11, P1 #17). The first page's
 * other fields are kept; `truncated` says the list went on past the cap.
 */
export async function allPages<Page extends { items: unknown[]; next: string | null }>(
  api: DirectoryApi,
  path: string,
  cap = LIST_CAP,
): Promise<Page & { truncated: boolean }> {
  const separator = path.includes("?") ? "&" : "?";
  const first = await api<Page>(`${path}${separator}limit=100`);
  const items = [...first.items];
  let next = first.next;
  while (next && items.length < cap) {
    const page = await api<Page>(`${path}${separator}limit=100&cursor=${encodeURIComponent(next)}`);
    items.push(...page.items);
    next = page.next;
  }
  return { ...first, items: items.slice(0, cap), next: null, truncated: next !== null || items.length > cap };
}
