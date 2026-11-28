/**
 * What to write to the log about an error. A failed database query's message carries the statement and every value
 * bound to it, which can be email addresses, session tokens and hashes, so only the database's own code, constraint
 * and first line are kept. The values never reach the log.
 */
import "server-only";

type DatabaseCause = { code?: unknown; constraint?: unknown; message?: unknown };

export function describeError(error: unknown): string {
  if (typeof error === "string") return withoutValues(error);
  if (!(error instanceof Error)) return "an error that wasn't an Error";
  if (!failedQuery(error.message)) return error.message;
  const cause = (error.cause ?? {}) as DatabaseCause;
  const parts = [
    typeof cause.code === "string" ? `code ${cause.code}` : null,
    typeof cause.constraint === "string" ? `constraint ${cause.constraint}` : null,
    typeof cause.message === "string" ? withoutValues(cause.message).split("\n")[0] : null,
  ].filter(Boolean);
  return `a database query failed${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

function failedQuery(message: string): boolean {
  return message.startsWith("Failed query") || /\nparams: /.test(message);
}

function withoutValues(message: string): string {
  return failedQuery(message) ? "a database query failed" : message;
}
