/**
 * Limits on repeated attempts (FR-008, SC-009, research R9). Per source, Better Auth's limiter, kept in the database
 * so it holds across instances. Per account, our own: after 10 failed sign-ins within 10 minutes, sign-in for that
 * email returns 429 for 15 minutes, whatever the source, while other accounts are unaffected. Each attempt is counted
 * atomically before its password is checked, so attempts sent in parallel can't get past the limit either (code
 * review 2026-11-11, P1 #9); one that doesn't end in a wrong password gives its count back.
 */
import "server-only";

import { APIError, isAPIError } from "better-auth/api";
import { and, eq, gte, sql } from "drizzle-orm";

import { signInFailures } from "../../db/schema/auth";
import { emailKey } from "./audit";
import type { AuthEnvironment, AuthParts } from "./internals";

export const ACCOUNT_LIMIT = { failures: 10, windowMinutes: 10, lockMinutes: 15 };

/**
 * Lifts an address's lock and forgets its failures, once its owner has reset the password through the emailed link.
 * Otherwise anyone could keep a person locked out by guessing, and resetting wouldn't let them back in.
 */
export async function clearSignInFailures(environment: AuthEnvironment, email: string): Promise<void> {
  await environment.db.delete(signInFailures).where(eq(signInFailures.accountKey, emailKey(environment.secret, email)));
}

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

  const tooMany = (lockedUntil: Date | null) =>
    new APIError(
      "TOO_MANY_REQUESTS",
      { code: "TOO_MANY_ATTEMPTS", message: "Too many failed sign-ins. Try again later." },
      { "Retry-After": String(Math.max(1, Math.ceil(((lockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000))) },
    );

  // Last, so a later hook that refuses the sign-in, such as single sign-on being required, can't leave the attempt
  // counted: Better Auth runs no after-hook to give it back then.
  parts.beforeLast.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
    const key = emailKey(secret, ctx.body.email);
    const now = new Date();
    const [current] = await db
      .select({ lockedUntil: signInFailures.lockedUntil })
      .from(signInFailures)
      .where(eq(signInFailures.accountKey, key));
    if (current?.lockedUntil && current.lockedUntil.getTime() > now.getTime()) throw tooMany(current.lockedUntil);
    // Reserve this attempt: the 11th within the window is refused even while the first 10 are still being checked.
    const stale = sql`${signInFailures.windowStartedAt} <= ${now}::timestamptz - make_interval(mins => ${windowMinutes})`;
    const [reserved] = await db
      .insert(signInFailures)
      .values({ accountKey: key, failures: 1, windowStartedAt: now })
      .onConflictDoUpdate({
        target: signInFailures.accountKey,
        set: {
          failures: sql`case when ${stale} then 1 else ${signInFailures.failures} + 1 end`,
          windowStartedAt: sql`case when ${stale} then ${now}::timestamptz else ${signInFailures.windowStartedAt} end`,
        },
      })
      .returning({ failures: signInFailures.failures, lockedUntil: signInFailures.lockedUntil });
    if (reserved && reserved.failures > failures) {
      await giveBack(key);
      throw tooMany(new Date(now.getTime() + lockMinutes * 60_000));
    }
  });

  /** An attempt that didn't end in a wrong password doesn't count. */
  async function giveBack(key: string) {
    await db
      .update(signInFailures)
      .set({ failures: sql`greatest(${signInFailures.failures} - 1, 0)` })
      .where(eq(signInFailures.accountKey, key));
  }

  parts.after.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
    const key = emailKey(secret, ctx.body.email);
    const returned = ctx.context.returned;
    if (isAPIError(returned) && returned.statusCode === 401) {
      // Counted when it started; the limit's failure locks the account.
      const now = new Date();
      await db
        .update(signInFailures)
        .set({ lockedUntil: sql`${now}::timestamptz + make_interval(mins => ${lockMinutes})` })
        .where(and(eq(signInFailures.accountKey, key), gte(signInFailures.failures, failures)));
    } else if (!isAPIError(returned)) {
      await db.delete(signInFailures).where(eq(signInFailures.accountKey, key));
    } else {
      // Refused some other way after its password was checked, such as an unverified email.
      await giveBack(key);
    }
  });
}
