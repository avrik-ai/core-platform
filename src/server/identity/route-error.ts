/** A refusal a route handler throws, answered with the API's error body (routes/route.ts). */
import "server-only";

import type { ErrorCode } from "../api/errors";

export type RouteErrorCode = Extract<ErrorCode, "not_found" | "invalid" | "taken" | "stale" | "lockout">;

export class RouteError extends Error {
  readonly code: RouteErrorCode;
  readonly extra: Record<string, unknown>;

  constructor(code: RouteErrorCode, message?: string, extra: Record<string, unknown> = {}) {
    super(message ?? code);
    this.name = "RouteError";
    this.code = code;
    this.extra = extra;
  }
}
