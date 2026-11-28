/**
 * Putting back an earlier password, or the whole database, and the operator's ways back: repair and accept-restore.
 */

import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { hashKeyedPassword } from "../../../src/server/auth/password-hash.ts";
import { acceptRestore, behindKeys, repairState } from "../../../src/server/trust/repair.ts";
import { seenFile } from "../../../src/server/trust/seen.ts";
import { loadVerifiedState } from "../../../src/server/trust/state.ts";
import { browser, createTestAuth } from "../auth/helpers.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { forgetRecentTamper, restart } from "./attacks/support.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OLD = "the first long passphrase";
const NEW = "the second long passphrase";

describe("rollback", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);

  it("an earlier password put back with SQL doesn't sign in", async () => {
    forgetRecentTamper();
    const setup = createTestAuth(database());
    const user = await make.user({ email: "rollback@example.com", email_verified: true });
    const accountId = newId();
    await database().query(
      "insert into core_platform.accounts (id, user_id, account_id, provider_id, password) values ($1, $2::uuid, $2::text, 'credential', $3)",
      [accountId, user.id, await hashKeyedPassword(database().db as never, OLD)],
    );
    const [before] = await database().query("select password, seal from core_platform.accounts where id = $1", [
      accountId,
    ]);
    // The person changes their password.
    await database().query("update core_platform.accounts set password = $2 where id = $1", [
      accountId,
      await hashKeyedPassword(database().db as never, NEW),
    ]);
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "rollback@example.com", password: NEW })).status,
    ).toBe(200);
    // Someone puts the old password back, with its own valid seal.
    await database().tamper("update core_platform.accounts set password = $2, seal = $3 where id = $1", [
      accountId,
      before?.password,
      before?.seal,
    ]);
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "rollback@example.com", password: OLD })).status,
    ).not.toBe(200);
  });

  it("a database put back from an older copy is refused until the operator accepts it", async () => {
    process.env.CORE_PLATFORM_STATE_DIR = mkdtempSync(join(tmpdir(), "cp-seen-"));
    const keys = await testTrust.keys();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const key = `org:${org.id}`;
    const [saved] = await database().query(
      "select seq, digest, statement from core_platform.authz_versions where key = $1",
      [key],
    );
    expect((await loadVerifiedState(database().db as never, keys, key)).locked).toBeNull();
    // A later change, which this instance sees.
    const team = await make.team(org.id);
    expect((await loadVerifiedState(database().db as never, keys, key)).locked).toBeNull();
    // The database goes back: the team and the statement as they were.
    await database().tamper("delete from core_platform.teams where id = $1", [team.id], { triggersOff: true });
    await database().tamper(
      "update core_platform.authz_versions set seq = $2, digest = $3, statement = $4 where key = $1",
      [key, saved?.seq, saved?.digest, saved?.statement],
      { triggersOff: true },
    );
    restart(database());
    const state = await loadVerifiedState(database().db as never, keys, key, { report: false });
    expect(state.locked?.check).toBe("behind");
    expect((await behindKeys(database().db as never, keys)).map((entry) => entry.key)).toContain(key);
    restart(database());
    const { authz: later } = createTestAuthz(database());
    expect(await asUser(later, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);

    expect(await acceptRestore(database().db as never, keys, "Test Operator")).toBeGreaterThan(0);
    restart(database());
    const { authz: accepted } = createTestAuthz(database());
    expect(await asUser(accepted, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    const [record] = await database().query(
      "select actor_label from core_platform.audit_log where action = 'platform:trust:restore-accepted'",
    );
    expect(record?.actor_label).toBe("Test Operator");
    seenFile().flush();
  });

  it("repair removes what someone added, or accepts what an operator checked, and is recorded", async () => {
    forgetRecentTamper();
    const keys = await testTrust.keys();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const outsider = await make.user();
    await database().tamper("insert into core_platform.org_members (id, org_id, user_id) values ($1, $2, $3)", [
      newId(),
      org.id,
      outsider.id,
    ]);
    const key = `org:${org.id}`;
    expect((await loadVerifiedState(database().db as never, keys, key, { report: false })).locked?.check).toBe(
      "digest",
    );
    const result = await repairState(database().db as never, keys, key, "Test Operator", "remove");
    expect(result.removed).toBe(1);
    restart(database());
    expect((await loadVerifiedState(database().db as never, keys, key, { report: false })).locked).toBeNull();
    const { authz: later } = createTestAuthz(database());
    expect(await asUser(later, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    expect(await database().query("select 1 from core_platform.org_members where user_id = $1", [outsider.id])).toEqual(
      [],
    );
    const records = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and action like 'platform:trust:%' order by at",
      [org.id],
    );
    expect(records.map((record) => record.action)).toEqual(
      expect.arrayContaining(["platform:trust:repaired", "platform:trust:tamper-resolved"]),
    );
  });

  // Repairing one state key mustn't accept another that was put back from an older copy.
  it("repairing one state key leaves another that went back still refused", async () => {
    forgetRecentTamper();
    process.env.CORE_PLATFORM_STATE_DIR = mkdtempSync(join(tmpdir(), "cp-seen-"));
    const keys = await testTrust.keys();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    // One org goes back to an earlier copy.
    const back = await world();
    const backKey = `org:${back.org.id}`;
    const [saved] = await database().query(
      "select seq, digest, statement from core_platform.authz_versions where key = $1",
      [backKey],
    );
    const team = await make.team(back.org.id);
    expect((await loadVerifiedState(database().db as never, keys, backKey)).locked).toBeNull();
    await database().tamper("delete from core_platform.teams where id = $1", [team.id], { triggersOff: true });
    await database().tamper(
      "update core_platform.authz_versions set seq = $2, digest = $3, statement = $4 where key = $1",
      [backKey, saved?.seq, saved?.digest, saved?.statement],
      { triggersOff: true },
    );
    // Another org has a record added with SQL, which the operator repairs.
    const other = await world();
    const otherKey = `org:${other.org.id}`;
    expect((await loadVerifiedState(database().db as never, keys, otherKey)).locked).toBeNull();
    await database().tamper("insert into core_platform.org_members (id, org_id, user_id) values ($1, $2, $3)", [
      newId(),
      other.org.id,
      (await make.user()).id,
    ]);
    await repairState(database().db as never, keys, otherKey, "Test Operator", "remove");
    restart(database());
    expect((await loadVerifiedState(database().db as never, keys, otherKey, { report: false })).locked).toBeNull();
    expect((await loadVerifiedState(database().db as never, keys, backKey, { report: false })).locked?.check).toBe(
      "behind",
    );
    expect((await behindKeys(database().db as never, keys)).map((entry) => entry.key)).toEqual([backKey]);
    await acceptRestore(database().db as never, keys, "Test Operator");
    seenFile().flush();
  });
});
