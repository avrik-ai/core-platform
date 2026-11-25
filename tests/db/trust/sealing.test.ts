/**
 * Sealing writes (src/server/trust/database.ts): what the platform writes is sealed and counted in its state key's
 * statement; SQL from outside the platform is refused or, with the triggers bypassed, leaves rows that don't verify
 * and that a later platform write won't approve.
 */
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { type CorePlatformDatabase, migrateCorePlatform } from "../../../src/db/migrate.ts";
import { apiKeys } from "../../../src/db/schema/access.ts";
import { authzVersions } from "../../../src/db/schema/authz.ts";
import { orgMembers, orgs } from "../../../src/db/schema/identity.ts";
import { computeDigest, TamperError, trustedDatabase } from "../../../src/server/trust/database.ts";
import { generateInstallationKey } from "../../../src/server/trust/keys.ts";
import { sealedTableNamed } from "../../../src/server/trust/registry.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { checkSeal, checkStatement } from "../../../src/server/trust/seal.ts";
import { TOUCH_FUNCTION_BODY } from "../../../src/server/trust/triggers.ts";
import { keyMismatch, readTrustState, upgradeTrust } from "../../../src/server/trust/upgrade.ts";
import { factories, outcome } from "../factories.ts";
import { emptyDatabase, migratedDatabase, testTrust } from "../helpers.ts";

const INSUFFICIENT_PRIVILEGE = "42501";

async function statementOk(db: ReturnType<typeof migratedDatabase>, key: string) {
  const keys = await testTrust.keys();
  const [state] = await db().db.select().from(authzVersions).where(eq(authzVersions.key, key));
  if (!state) return "missing";
  const check = checkStatement(keys, state.statement, key, state.seq, state.digest);
  if (check !== "ok") return check;
  const recomputed = await computeDigest(db().db as never, keys, key, 1, true);
  return recomputed === state.digest ? "ok" : "digest differs";
}

describe("sealing what the platform writes", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("refuses SQL that changes a sealed table outside the platform", async () => {
    const org = await make.org();
    expect(
      await outcome(
        database().pool.query("update core_platform.orgs set slug = 'taken-by-sql' where id = $1", [org.id]),
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(
      await outcome(
        database().pool.query("insert into core_platform.orgs (id, name, slug) values ($1, 'X', 'x-by-sql')", [
          newId(),
        ]),
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("seals rows written in a transaction, outside one, and from SQL run as the platform", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const user = await make.user();
    const memberTable = sealedTableNamed("org_members");
    if (!memberTable) throw new Error("org_members isn't sealed");
    // Outside a transaction: a deferred write.
    const [member] = await database()
      .db.insert(orgMembers)
      .values({ id: newId(), orgId: org.id as string, userId: user.id as string })
      .returning();
    const [read] = await database()
      .db.select()
      .from(orgMembers)
      .where(eq(orgMembers.id, member?.id as string));
    expect(checkSeal(keys, memberTable, read as never)).toBe("ok");
    // In a transaction.
    await database().db.transaction(async (tx) => {
      await tx
        .update(orgMembers)
        .set({ status: "suspended" })
        .where(eq(orgMembers.id, member?.id as string));
    });
    const [suspended] = await database()
      .db.select()
      .from(orgMembers)
      .where(eq(orgMembers.id, member?.id as string));
    expect(suspended?.status).toBe("suspended");
    expect(checkSeal(keys, memberTable, suspended as never)).toBe("ok");
    // The factories' SQL, as the platform.
    const orgTable = sealedTableNamed("orgs");
    const [orgRow] = await database()
      .db.select()
      .from(orgs)
      .where(eq(orgs.id, org.id as string));
    expect(checkSeal(keys, orgTable as never, orgRow as never)).toBe("ok");
    expect(await statementOk(database, `org:${org.id}`)).toBe("ok");
    expect(await statementOk(database, `cred:${String(user.id).slice(-2)}`)).toBe("ok");
  });

  it("keeps a statement right through inserts, updates and deletes", async () => {
    const org = await make.org();
    const user = await make.user();
    await make.orgMember(org.id, user.id);
    const team = await make.team(org.id);
    const teamMember = await make.teamMember(team.id, org.id, user.id);
    await database().query("delete from core_platform.team_members where id = $1", [teamMember.id]);
    await database().query("update core_platform.teams set removed_at = now() where id = $1", [team.id]);
    expect(await statementOk(database, `org:${org.id}`)).toBe("ok");
  });

  it("updates columns a seal leaves out without a transaction, and the seal still verifies", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const account = await make.serviceAccount(org.id);
    const key = await make.apiKey(org.id, account.id);
    await database()
      .db.update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, key.id as string));
    const [row] = await database()
      .db.select()
      .from(apiKeys)
      .where(eq(apiKeys.id, key.id as string));
    expect(row?.lastUsedAt).toBeInstanceOf(Date);
    expect(checkSeal(keys, sealedTableNamed("api_keys") as never, row as never)).toBe("ok");
  });

  it("won't approve a change made with SQL when the platform later changes the same row", async () => {
    const org = await make.org();
    const user = await make.user();
    const member = await make.orgMember(org.id, user.id, { status: "suspended" });
    // Someone with database access reinstates the member, with the triggers bypassed.
    await database().tamper("update core_platform.org_members set status = 'active' where id = $1", [member.id]);
    const keys = await testTrust.keys();
    const [tampered] = await database()
      .db.select()
      .from(orgMembers)
      .where(eq(orgMembers.id, member.id as string));
    expect(checkSeal(keys, sealedTableNamed("org_members") as never, tampered as never)).toBe("mismatch");
    // A later platform change to the same row is refused instead of sealing the reinstatement.
    const error = await database()
      .db.update(orgMembers)
      .set({ lastSsoAt: new Date() })
      .where(eq(orgMembers.id, member.id as string))
      .then(
        () => null,
        (failure: unknown) => failure,
      );
    expect(error).toBeInstanceOf(TamperError);
    const [after] = await database()
      .db.select()
      .from(orgMembers)
      .where(eq(orgMembers.id, member.id as string));
    expect(after?.lastSsoAt).toBeNull();
  });

  it("refuses to seal when the trigger function isn't the platform's", async () => {
    const client = await database().pool.connect();
    try {
      await client.query("begin");
      // The same function with one more line: it still records rows, but it isn't the platform's.
      const body = TOUCH_FUNCTION_BODY.replace("BEGIN", "BEGIN\n  PERFORM 1;");
      await client.query(
        `create or replace function core_platform.trust_touch() returns trigger language plpgsql as $fn$${body}$fn$`,
      );
      const db = trustedDatabase(drizzle(client) as unknown as CorePlatformDatabase, testTrust);
      const failure = await db
        .insert(orgs)
        .values({ id: newId(), name: "Replaced trigger", slug: `replaced-${newId().slice(-8)}` })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(TamperError);
      expect((failure as TamperError).check).toBe("trigger");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

describe("protecting an installation", () => {
  const database = emptyDatabase();

  it("seals what's there, signs every state, refuses another key, and runs only once", async () => {
    await migrateCorePlatform(database().db as never);
    const plain = drizzle(database().pool);
    const org = newId();
    await plain.execute(
      sql`insert into core_platform.orgs (id, name, slug) values (${org}, 'Before', 'before-protection')`,
    );
    expect((await readTrustState(plain as never)).protectedAt).toBeNull();

    const result = await upgradeTrust(plain as never, testTrust);
    expect(result.alreadyProtected).toBe(false);
    expect(result.sealed).toBeGreaterThan(0);
    const state = await readTrustState(plain as never);
    expect(state.protectedAt).toBeInstanceOf(Date);
    expect(state.passwordDeadline?.getTime()).toBeGreaterThan(Date.now() + 89 * 86_400_000);
    expect(state.keyVersions.map((entry) => entry.version)).toEqual([1]);
    expect(await statementOk(database as never, `org:${org}`)).toBe("ok");
    expect(await statementOk(database as never, "builtins")).toBe("ok");

    expect((await upgradeTrust(plain as never, testTrust)).alreadyProtected).toBe(true);
    const other = createTrustRuntime({ keys: { id: "other", load: async () => [generateInstallationKey(1)] } });
    expect(keyMismatch(await other.keys(), state)).toMatch(/doesn't match this installation/);
    await expect(upgradeTrust(plain as never, other)).rejects.toThrow(/doesn't match/);
  });
});
