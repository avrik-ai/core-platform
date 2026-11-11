/**
 * The versioned API's one error shape (feature 008, research R9, contracts/http.md "Common rules"). Every layer builds
 * its error responses here, so features 003 to 008 answer alike.
 */
import "server-only";

import { z } from "zod";

/** Every error code and its HTTP status. */
export const ERROR_STATUS = {
  unauthenticated: 401,
  forbidden_origin: 403,
  sso_required: 403,
  escalation: 403,
  not_found: 404,
  method_not_allowed: 405,
  stale: 409,
  taken: 409,
  managed: 409,
  lockout: 409,
  provider_not_configured: 409,
  org_changed: 409,
  // Feature 009: licensing.
  keys_disabled: 409,
  seat_limit: 409,
  app_limit: 409,
  module_read_only: 409,
  invalid: 422,
  connect_failed: 422,
  export_too_large: 422,
  rate_limited: 429,
  limit: 429,
  internal: 500,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

const MESSAGES: Record<ErrorCode, string> = {
  unauthenticated: "Sign in, or send a valid API key or token.",
  forbidden_origin: "This request must come from the console's own site.",
  sso_required: "This org requires single sign-on.",
  escalation: "You can't give access you don't hold yourself.",
  not_found: "Not found.",
  method_not_allowed: "Method not allowed.",
  stale: "This changed since you loaded it. Reload and try again.",
  taken: "That name is already in use.",
  managed: "This is managed elsewhere and can't be changed here.",
  lockout: "That change would lock people out.",
  provider_not_configured: "This provider isn't set up in this installation.",
  org_changed: "Your current org changed in another tab.",
  keys_disabled: "This console doesn't accept license keys. Licenses come from billing.",
  seat_limit: "All the module's seats are assigned.",
  app_limit: "The module is on in as many Apps as its license allows.",
  module_read_only: "The module is read-only until the license is renewed.",
  invalid: "The request isn't valid.",
  connect_failed: "The connection couldn't be completed.",
  export_too_large: "Too many records to export. Narrow the date range.",
  rate_limited: "Too many requests. Try again shortly.",
  limit: "A limit was reached.",
  internal: "Something went wrong.",
  unavailable: "A service this needs is unavailable. Try again shortly.",
};

/** The error body every route answers with (SCIM's RFC 7644 errors excepted). */
export const errorBody = z
  .object({
    error: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    // `/authz/decisions` names each refused record by its index in the batch (research R9).
    problems: z
      .union([z.array(z.string()), z.array(z.object({ index: z.number().int(), reason: z.string() }))])
      .optional(),
    fields: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    field: z.string().optional(),
    missing: z.array(z.object({ action: z.string(), scope: z.string() })).optional(),
    retryAfter: z.number().int().nonnegative().optional(),
    code: z.string().optional(),
    // Feature 009: a refused license key's reason (contracts/license-key.md).
    reason: z.string().optional(),
  })
  .catchall(z.unknown())
  .meta({ id: "ErrorBody", description: "Every error from the versioned API." });

export type ErrorBody = z.infer<typeof errorBody>;

/** An error response: `{ error, message, ...extra }` with its status, `no-store`, and `Retry-After` when given. */
export function errorResponse(
  code: ErrorCode,
  message?: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  const retry: Record<string, string> =
    typeof extra.retryAfter === "number" ? { "retry-after": String(extra.retryAfter) } : {};
  return Response.json(
    { error: code, message: message ?? MESSAGES[code], ...extra },
    { status: ERROR_STATUS[code], headers: { "cache-control": "no-store", ...retry, ...headers } },
  );
}

/**
 * A service account key over its request limit (feature 008, FR-013a, research R6). Thrown by authenticateRequest
 * before anything is authorized; the API's dispatchers answer it with `response()`, and so can product route handlers
 * that call authenticateRequest themselves.
 */
export class RateLimitedError extends Error {
  constructor(readonly retryAfter: number) {
    super(`Too many requests with this key. Try again in ${retryAfter} seconds.`);
    this.name = "RateLimitedError";
  }

  response(): Response {
    return errorResponse("rate_limited", this.message, { retryAfter: this.retryAfter });
  }
}
