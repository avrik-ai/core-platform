/**
 * A session made in the same platform transaction as its person's records, as single sign-on does for someone new:
 * the identity check reads through that transaction and accepts what it wrote, while a record written with SQL, or one
 * put back from before, still refuses.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { accounts } from "../../../src/db/schema/auth.ts";
import { users } from "../../../src/db/schema/identity.ts";
import { identityVerifies } from "../../../src/server/auth/trust-checks.ts";
import { platformTransaction } from "../../../src/server/trust/database.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

describe("a session made in the transaction that wrote its person", () => {
  const database = migratedDatabase();
  const environment = () => ({ db: database().db }) as never;

  it("is accepted inside that transaction, and the records verify once it commits", async () => {
    const id = newId();
    const inside = await platformTransaction(database().db as never, testTrust, async (tx) => {
      await tx.insert(users).values({ id, email: `${id}@example.com`, name: "New Person", emailVerified: true });
      await tx
        .insert(accounts)
        .values({ id: newId(), userId: id, accountId: id, providerId: "sso" } as typeof accounts.$inferInsert);
      return identityVerifies(environment(), id);
    });
    expect(inside).toBe(true);
    expect(await identityVerifies(environment(), id)).toBe(true);
  });

  it("still refuses a person whose committed record was written with SQL", async () => {
    const id = newId();
    await database().tamper(
      "insert into core_platform.users (id, email, name, email_verified) values ($1, $2, 'Forged', true)",
      [id, `${id}@example.com`],
    );
    const inside = await platformTransaction(database().db as never, testTrust, async (tx) => {
      // The transaction writes something else; the forged record isn't its own.
      await tx.update(users).set({ name: "Forged" }).where(eq(users.id, newId()));
      return identityVerifies(environment(), id);
    });
    expect(inside).toBe(false);
    expect(await identityVerifies(environment(), id)).toBe(false);
  });
});
