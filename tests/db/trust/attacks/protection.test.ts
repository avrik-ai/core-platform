/**
 * Attacks on the protection itself: clearing the record that the installation is protected, removing a group's
 * statement so the next change signs what's there, and a backend credential inserted with SQL.
 */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { generateKey } from "../../../../src/server/auth/credentials.ts";
import { verifyBackendCredential } from "../../../../src/server/authz/backend-credentials.ts";
import { forgetProtection } from "../../../../src/server/trust/protection.ts";
import { TrustNotReadyError, upgradeTrust } from "../../../../src/server/trust/upgrade.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../../helpers.ts";
import { restart } from "./support.ts";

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
    // A process that never saw it protected, and an operator who runs the upgrade: refused, nothing resealed.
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
