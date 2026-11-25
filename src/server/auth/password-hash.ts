/**
 * Keyed password storage (docs/security.md): a password is run through an HMAC under the installation's `password`
 * key before Better Auth's scrypt, and stored as `cp2$<key version>$<scrypt hash>`. A copy of the database alone can't
 * test any password against it, not even a weak one, since nobody can compute the input to scrypt without the key.
 *
 * A password stored before the installation was protected is still accepted until its deadline
 * (`trust_meta.password_deadline`), and its owner's next successful sign-in stores it in the keyed form.
 */
import "server-only";

import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { accounts } from "../../db/schema/auth";
import { trustMeta } from "../../db/schema/trust";
import type { KeyCache } from "../trust/seal";
import { keysOf } from "../trust/verify";
import { isKeyedPassword, KEYED_PASSWORD, KEYED_PREFIX, legacyPasswordCount, notKeyed } from "./password-format";
import { createHmac } from "node:crypto";

function keyedInput(keys: KeyCache, version: number, password: string): string | null {
  const key = keys.purpose("password", version);
  return key ? createHmac("sha256", key).update(password, "utf8").digest("hex") : null;
}

export async function hashKeyedPassword(db: CorePlatformDatabase, password: string): Promise<string> {
  const keys = await keysOf(db);
  const version = keys.current.version;
  return `${KEYED_PREFIX}${version}$${await hashPassword(keyedInput(keys, version, password) as string)}`;
}

let deadlineCache: { at: number; deadline: Date | null } | undefined;

/** When passwords stored before protection stop working, or null before the installation is protected. */
async function legacyDeadline(db: CorePlatformDatabase): Promise<Date | null> {
  if (deadlineCache && Date.now() - deadlineCache.at < 60_000) return deadlineCache.deadline;
  const [meta] = await db.select({ deadline: trustMeta.passwordDeadline }).from(trustMeta);
  deadlineCache = { at: Date.now(), deadline: meta?.deadline ?? null };
  return deadlineCache.deadline;
}

/** For tests: read the deadline again. */
export function forgetPasswordDeadline(): void {
  deadlineCache = undefined;
}

export async function verifyKeyedPassword(db: CorePlatformDatabase, hash: string, password: string): Promise<boolean> {
  const match = KEYED_PASSWORD.exec(hash);
  if (match) {
    const input = keyedInput(await keysOf(db), Number(match[1]), password);
    return input !== null && verifyPassword({ hash: match[2] as string, password: input });
  }
  // From before protection: accepted until the deadline. Before protection there's none, so it's always accepted.
  const deadline = await legacyDeadline(db);
  if (deadline && deadline.getTime() <= Date.now()) return false;
  return verifyPassword({ hash, password });
}

/** Stores a person's password in the keyed form, if it isn't already. Called after they sign in with it. */
export async function upgradePassword(db: CorePlatformDatabase, userId: string, password: string): Promise<void> {
  const [account] = await db
    .select({ id: accounts.id, password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  if (!account?.password) return;
  // A password from before protection is keyed now; one keyed with an older key version moves to the current one.
  const current = (await keysOf(db)).current.version;
  const version = Number(KEYED_PASSWORD.exec(account.password)?.[1] ?? 0);
  if (version === current) return;
  await db
    .update(accounts)
    .set({ password: await hashKeyedPassword(db, password) })
    .where(and(eq(accounts.id, account.id), eq(accounts.password, account.password)));
}

export { isKeyedPassword, legacyPasswordCount };
