/**
 * Checks that the identity records Better Auth reads were written by the platform (docs/security.md):
 *
 * - **Every sign-in**: before a session is created, the person's user record and every one of their sign-in account
 *   links must verify. So a password hash copied onto their account, a third-party identity linked to them with SQL,
 *   or an email address changed with SQL signs nobody in.
 * - **Verification records** (password reset links, sign-in state): Better Auth's lookups return a record only when it
 *   verifies, so one written with SQL can't reset a password or complete a sign-in.
 *
 * Records a transaction is still creating aren't visible outside it, and are the platform's own; a record someone
 * wrote with SQL is committed, so it's always checked.
 */
import "server-only";

import { eq } from "drizzle-orm";

import { accounts, verifications } from "../../db/schema/auth";
import { users } from "../../db/schema/identity";
import { currentPlatformTransaction, touchedHere } from "../trust/database";
import { credentialGroup } from "../trust/registry";
import { loadVerifiedState, rowsOf } from "../trust/state";
import { keysOf, rowVerifies } from "../trust/verify";
import type { AuthEnvironment, AuthParts } from "./internals";

type VerificationRecord = { id: string; identifier?: string; value?: string } | null;
type InternalAdapter = {
  findVerificationValue: (identifier: string) => Promise<VerificationRecord>;
  consumeVerificationValue?: (identifier: string) => Promise<VerificationRecord>;
};

/**
 * Whether a user's identity records all verify. A session can be made in the same platform transaction that wrote the
 * person's records, as single sign-on does for a new person: those records are read through that transaction, and the
 * ones it wrote are the platform's own, sealed when it commits. Every other record must verify as committed.
 */
export async function identityVerifies(environment: AuthEnvironment, userId: string): Promise<boolean> {
  const { db } = environment;
  const tx = currentPlatformTransaction();
  const reader = (tx ?? db) as typeof db;
  const ownUsers = tx ? await touchedHere(tx, "users") : new Set<string>();
  const ownAccounts = tx ? await touchedHere(tx, "accounts") : new Set<string>();
  // Not finding the person's record isn't a pass. A person signed in by an extension's provider may have no sign-in
  // account record.
  const [user] = await reader.select().from(users).where(eq(users.id, userId));
  if (!user) return false;
  const userIsNew = ownUsers.has(JSON.stringify([user.id]));
  if (!userIsNew && !(await rowVerifies(db, users, user))) return false;
  const links = await reader.select().from(accounts).where(eq(accounts.userId, userId));
  const committed = links.filter((link) => !ownAccounts.has(JSON.stringify([link.id])));
  for (const link of committed) if (!(await rowVerifies(db, accounts, link))) return false;
  return currentInGroup(
    db,
    userId,
    userIsNew ? [] : [{ table: "users", row: user }],
    committed.map((row) => ({ table: "accounts", row })),
  );
}

/**
 * Whether a person's committed records are the current ones of their credential group (docs/security.md): an old
 * copy of a record put back with SQL, such as the password from before a change, has a valid seal, but the group's
 * signed statement no longer counts it, so the group is locked and nobody in it signs in until it's repaired.
 */
export async function currentInGroup(
  db: AuthEnvironment["db"],
  userId: string,
  ...groups: { table: string; row: Record<string, unknown> }[][]
): Promise<boolean> {
  const records = groups.flat();
  if (records.length === 0) return true;
  const state = await loadVerifiedState(db, await keysOf(db), credentialGroup(userId));
  if (state.locked) return false;
  for (const { table, row } of records) {
    const current = rowsOf(state, table).find((candidate) => candidate.id === row.id);
    if (!current || current.seal !== row.seal) return false;
  }
  return true;
}

/** Whether a verification record Better Auth found is one the platform wrote, unchanged. */
async function verificationVerifies(environment: AuthEnvironment, found: VerificationRecord): Promise<boolean> {
  if (!found) return true;
  const { db } = environment;
  const [row] = await db.select().from(verifications).where(eq(verifications.id, found.id));
  // Better Auth found it, so a committed record should be here; one that isn't wasn't the platform's.
  if (!row) return false;
  if (!(await rowVerifies(db, verifications, row))) return false;
  // The record Better Auth uses must be the one that verified, not a second answer for the same id.
  return (
    (found.identifier === undefined || found.identifier === row.identifier) &&
    (found.value === undefined || found.value === row.value)
  );
}

export function trustParts(environment: AuthEnvironment, parts: AuthParts) {
  parts.databaseHooks.sessionCreateBefore.push(async (session) => {
    const userId = typeof session.userId === "string" ? session.userId : null;
    if (userId && !(await identityVerifies(environment, userId))) return false;
    return session;
  });

  parts.options.push({
    plugins: [
      {
        id: "core-platform-trust",
        init(context: { internalAdapter: InternalAdapter }) {
          const adapter = context.internalAdapter;
          const find = adapter.findVerificationValue.bind(adapter);
          adapter.findVerificationValue = async (identifier) => {
            const found = await find(identifier);
            return (await verificationVerifies(environment, found)) ? found : null;
          };
          const consume = adapter.consumeVerificationValue?.bind(adapter);
          if (consume) {
            adapter.consumeVerificationValue = async (identifier) => {
              // Checked before it's consumed: once it's gone there's nothing left to check.
              const found = await find(identifier);
              if (!(await verificationVerifies(environment, found))) return null;
              const consumed = await consume(identifier);
              return consumed && found && consumed.id !== found.id ? null : consumed;
            };
          }
          return {};
        },
      },
    ],
  });
}
