/**
 * The stored password formats (password-hash.ts), without Better Auth, so the operator CLI can report on them.
 * `cp2$<key version>$<scrypt hash>` is keyed with the installation key; anything else is from before protection.
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { accounts } from "../../db/schema/auth";

export const KEYED_PASSWORD = /^cp2\$([1-9][0-9]{0,5})\$(.+)$/;
export const KEYED_PREFIX = "cp2$";

export function isKeyedPassword(hash: string | null | undefined): boolean {
  return typeof hash === "string" && KEYED_PASSWORD.test(hash);
}

export const notKeyed = sql`${accounts.password} not like ${`${KEYED_PREFIX}%`}`;

/** How many sign-in accounts still hold a password from before protection, for `trust status`. */
export async function legacyPasswordCount(db: CorePlatformDatabase): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(accounts)
    .where(and(eq(accounts.providerId, "credential"), sql`${accounts.password} is not null`, notKeyed));
  return row?.count ?? 0;
}
