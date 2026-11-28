/**
 * Attacks on the protection itself: clearing the record that the installation is protected, removing a group's
 * statement so the next change signs what's there, and a backend credential inserted with SQL.
 */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { generateKey } from "../../../../src/server/auth/credentials.ts";
import { verifyBackendCredential } from "../../../../src/server/authz/backend-credentials.ts";
import { forgetProtection, installationProtected } from "../../../../src/server/trust/protection.ts";
import { markSeenProtected, TrustNotReadyError, upgradeTrust } from "../../../../src/server/trust/upgrade.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../../helpers.ts";
import { restart } from "./support.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("attack: the protection itself", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("the record of protection can't be cleared, and clearing it anyway changes nothing", async () => {
    await expect(database().pool.query("update core_platform.trust_meta set protected_at = null")).rejects.toThrow(
      /stays protected/,
    );
    await expect(database().pool.query("delete from core_platform.trust_keys")).rejects.toThrow(/stays as it is/);

    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    // As the owner, with every trigger off: clear the record, then remove a Deny's worth of records.
    await database().tamper("update core_platform.trust_meta set protected_at = null", [], { triggersOff: true });
    await database().tamper("delete from core_platform.role_assignments where org_id = $1", [org.id], {
      triggersOff: true,
    });
    restart(database());
    // This process saw the installation protected, so the org is locked, not read leniently.
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    // A process that never saw it protected, such as an operator's command: the recorded key versions still say so,
    // so it reads as strictly, and the org stays locked.
    forgetProtection();
    expect(await installationProtected(database().db as never)).toBe(true);
    restart(database());
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    // An operator who runs the upgrade: refused, nothing resealed.
    forgetProtection();
    await expect(upgradeTrust(database().db as never, testTrust)).rejects.toThrow(TrustNotReadyError);
    await database().tamper("update core_platform.trust_meta set protected_at = now()", [], { triggersOff: true });
  });

  it("a group whose statement was removed isn't signed again by the next change", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const kept = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await database().tamper("delete from core_platform.role_assignments where id = $1", [kept.id], {
      triggersOff: true,
    });
    await database().tamper("update core_platform.authz_versions set digest = null, statement = null where key = $1", [
      `org:${org.id}`,
    ]);
    restart(database());
    // The next change the platform makes under the org is refused, so the lock stays.
    await expect(assign({ org: org.id, role: builtInRole("demo:editor"), user: user.id })).rejects.toThrow(
      /missing|Nothing was saved|wasn't saved/,
    );
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
  });

  it("a backend credential inserted with SQL is refused", async () => {
    const { key, prefix, hash } = generateKey("acb");
    await database().tamper(
      "insert into core_platform.backend_credentials (id, name, key_prefix, key_hash) values ($1, 'forged', $2, $3)",
      [newId(), prefix, hash],
    );
    const request = new Request("http://localhost/x", { headers: { authorization: `Bearer ${key}` } });
    expect(await verifyBackendCredential(database().db as never, request)).toBeNull();
  });
});

// Its own database: the cases above leave records changed under their orgs.
describe("attack: the upgrade after the record of protection is cleared", () => {
  const database = migratedDatabase();
  const { world } = worlds(database);

  // With the record cleared, a console in production refuses to start and an operator runs the upgrade. It must not
  // seal what was planted meanwhile.
  it("with the record cleared, the upgrade doesn't seal planted records or sign a group with no statement", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const other = await world();
    const clear = () =>
      database().tamper("update core_platform.trust_meta set protected_at = null", [], { triggersOff: true });
    const restore = () =>
      database().tamper("update core_platform.trust_meta set protected_at = now()", [], { triggersOff: true });
    const upgrade = () => {
      forgetProtection();
      return upgradeTrust(database().db as never, testTrust);
    };

    // Nothing else changed: the record is restored, and nothing is sealed.
    await clear();
    expect(await upgrade()).toEqual({ alreadyProtected: false, sealed: 0 });

    // A role assignment planted with no seal.
    await clear();
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, app_id)
       values ($1, $2, $3, 'user', $4, $5)`,
      [newId(), org.id, builtInRole("demo:editor"), user.id, appA.id],
      { triggersOff: true },
    );
    await expect(upgrade()).rejects.toThrow(/role_assignments \(1 record without a valid seal\)/);
    const [planted] = await database().query<{ seal: string | null }>(
      "select seal from core_platform.role_assignments where org_id = $1 and user_id = $2",
      [org.id, user.id],
    );
    expect(planted?.seal).toBeNull();
    await database().tamper("delete from core_platform.role_assignments where org_id = $1 and user_id = $2", [
      org.id,
      user.id,
    ]);

    // A group's statement removed, so that what is under it now would be signed as it is.
    const [signed] = await database().query<{ digest: string; statement: string }>(
      "select digest, statement from core_platform.authz_versions where key = $1",
      [`org:${other.org.id}`],
    );
    await database().tamper("update core_platform.authz_versions set digest = null, statement = null where key = $1", [
      `org:${other.org.id}`,
    ]);
    await expect(upgrade()).rejects.toThrow(new RegExp(`org:${other.org.id} \\(no statement\\)`));
    const [unsigned] = await database().query<{ statement: string | null }>(
      "select statement from core_platform.authz_versions where key = $1",
      [`org:${other.org.id}`],
    );
    expect(unsigned?.statement).toBeNull();
    await database().tamper(
      "update core_platform.authz_versions set digest = $2, statement = $3 where key = $1",
      [`org:${other.org.id}`, signed?.digest, signed?.statement],
      { triggersOff: true },
    );

    // Every trace in the database removed, key versions included: only this instance's own record, outside the
    // database, still says the installation was protected. A planted record still isn't sealed.
    process.env.CORE_PLATFORM_STATE_DIR = mkdtempSync(join(tmpdir(), "cp-seen-"));
    const keys = await testTrust.keys();
    // As a console's start against the protected installation notes.
    await markSeenProtected(database().db as never, keys);
    await database().tamper("delete from core_platform.trust_keys", [], { triggersOff: true });
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, app_id)
       values ($1, $2, $3, 'user', $4, $5)`,
      [newId(), org.id, builtInRole("demo:editor"), user.id, appA.id],
      { triggersOff: true },
    );
    await expect(upgrade()).rejects.toThrow(/role_assignments \(1 record without a valid seal\)/);
    await database().tamper("delete from core_platform.role_assignments where org_id = $1 and user_id = $2", [
      org.id,
      user.id,
    ]);
    expect(await upgrade()).toEqual({ alreadyProtected: false, sealed: 0 });
    await restore();
  });
});
