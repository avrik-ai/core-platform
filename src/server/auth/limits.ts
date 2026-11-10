/**
 * Limits on repeated attempts (FR-008, SC-009, research R9). Per source, Better Auth's limiter, kept in the database
 * so it holds across instances. Per account, our own: after 10 failed sign-ins within 10 minutes, sign-in for that
 * email returns 429 for 15 minutes, whatever the source, while other accounts are unaffected.
 */
import "server-only";

import { APIError, isAPIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";

import { signInFailures } from "../../db/schema/auth";
import { emailKey } from "./audit";
import type { AuthEnvironment, AuthParts } from "./internals";

export const ACCOUNT_LIMIT = { failures: 10, windowMinutes: 10, lockMinutes: 15 };

export function limitParts(environment: AuthEnvironment, parts: AuthParts) {
  parts.options.push({
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimit",
      // Better Auth's defaults already limit sign-in, sign-up and email sending. These add the rest.
      customRules: {
        "/reset-password": { window: 60, max: 5 },
        "/verify-email": { window: 60, max: 10 },
      },
    },
  });

  const { db, secret } = environment;
  const { failures, windowMinutes, lockMinutes } = ACCOUNT_LIMIT;

  parts.before.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
    const [row] = await db
      .select({ lockedUntil: signInFailures.lockedUntil })
      .from(signInFailures)
      .where(eq(signInFailures.accountKey, emailKey(secret, ctx.body.email)));
    if (row?.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
      const retryAfter = Math.ceil((row.lockedUntil.getTime() - Date.now()) / 1000);
      throw new APIError(
        "TOO_MANY_REQUESTS",
        { code: "TOO_MANY_ATTEMPTS", message: "Too many failed sign-ins. Try again later." },
        { "Retry-After": String(retryAfter) },
      );
    }
  });

  parts.after.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
    const key = emailKey(secret, ctx.body.email);
    const returned = ctx.context.returned;
    if (isAPIError(returned) && returned.statusCode === 401) {
      const now = new Date();
      const stale = sql`${signInFailures.windowStartedAt} <= ${now}::timestamptz - make_interval(mins => ${windowMinutes})`;
      const next = sql`case when ${stale} then 1 else ${signInFailures.failures} + 1 end`;
      await db
        .insert(signInFailures)
        .values({ accountKey: key, failures: 1, windowStartedAt: now })
        .onConflictDoUpdate({
          target: signInFailures.accountKey,
          set: {
            failures: next,
            windowStartedAt: sql`case when ${stale} then ${now}::timestamptz else ${signInFailures.windowStartedAt} end`,
            lockedUntil: sql`case when ${next} >= ${failures}
              then ${now}::timestamptz + make_interval(mins => ${lockMinutes}) else ${signInFailures.lockedUntil} end`,
          },
        });
    } else if (!isAPIError(returned)) {
      await db.delete(signInFailures).where(eq(signInFailures.accountKey, key));
    }
  });
}
