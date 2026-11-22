/**
 * @avrik-ai/core-platform/api: the typed client for non-UI clients of the versioned REST API: CLIs, agents, MCP servers
 * and scripts (feature 008, FR-026, contracts/api-client.md). No React and no server-only code, so it runs anywhere
 * with `fetch`: Node 22 or later, Bun, Deno and edge runtimes. Its types are generated from openapi.json.
 */
import createClient, { type Client, type Middleware } from "openapi-fetch";

import type { components, paths } from "./openapi";

export type { components, paths };

export const API_VERSION = "v1";
export const API_PREFIX = "/api/core-platform/v1";

type Schemas = components extends { schemas: infer S } ? S : never;
type Schema<Name extends string> = Schemas extends Record<Name, infer T> ? T : unknown;

/** Every error from the API: `error` is the code, `message` says what happened. */
export type ErrorBody =
  Schema<"ErrorBody"> extends never
    ? { error: string; message: string; [detail: string]: unknown }
    : Schema<"ErrorBody">;

/** A page of a list: `next` is the cursor for the following page, or null on the last one. */
export type Page<T> = { items: T[]; next: string | null };

export type ServiceAccountSummary = Schema<"ServiceAccountSummary">;
export type KeySummary = Schema<"KeySummary">;
export type AuditRecordSummary = Schema<"AuditRecordSummary">;
export type AuditRecordDetail = Schema<"AuditRecordDetail">;

export type CorePlatformClientOptions = {
  /** The console's address, such as "https://console.example.com". The API prefix is added. */
  baseUrl: string;
  /** A service account key or personal token (acp_…), or a short-lived token. */
  token?: string | undefined;
  /** Called before each request instead of `token`, such as to refresh a short-lived token. */
  getToken?: (() => string | Promise<string>) | undefined;
  fetch?: typeof fetch | undefined;
};

export type CorePlatformClient = Client<paths>;

const apiBase = (baseUrl: string) => `${baseUrl.replace(/\/+$/, "")}${API_PREFIX}`;

/**
 * A client for the API, with typed paths, parameters and results. HTTP errors come back as `{ error }` rather than
 * throwing; network errors throw. The token is sent only to `baseUrl`.
 */
export function createCorePlatformClient(options: CorePlatformClientOptions): CorePlatformClient {
  const base = apiBase(options.baseUrl);
  const client = createClient<paths>({ baseUrl: base, ...(options.fetch ? { fetch: options.fetch } : {}) });
  const auth: Middleware = {
    async onRequest({ request }) {
      if (!request.url.startsWith(`${base}/`) && request.url !== base) return request;
      const token = options.getToken ? await options.getToken() : options.token;
      if (token) request.headers.set("authorization", `Bearer ${token}`);
      return request;
    },
  };
  client.use(auth);
  return client;
}

/**
 * Exchanges a key, personal token or session for a 15-minute token for backends (feature 003), optionally for one
 * App. Throws with the API's error message when the exchange is refused.
 */
export async function exchangeToken(options: {
  baseUrl: string;
  token: string;
  appId?: string | undefined;
  fetch?: typeof fetch | undefined;
}): Promise<{ token: string; expiresAt: string }> {
  const run = options.fetch ?? fetch;
  const response = await run(`${apiBase(options.baseUrl)}/auth/token`, {
    method: "POST",
    headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
    body: JSON.stringify(options.appId ? { appId: options.appId } : {}),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof body.message === "string" ? body.message : `Token exchange failed (${response.status})`);
  }
  return body as { token: string; expiresAt: string };
}
