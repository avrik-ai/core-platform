/**
 * Feature 004's storage rules (task T009, data-model.md): App-only roles, protected built-ins, append-only versions
 * and generated policies, same-org links, and which changes bump an org's authorization version.
 */

import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { sealTouched } from "../../../src/server/trust/database.ts";
import { TOUCHED_TABLE_SQL } from "../../../src/server/trust/triggers.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

describe("authorization storage rules", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const query = (text: string, values: unknown[] = []) => database().query(text, values);

  const permissionSet = (orgId: unknown, row: Record<string, unknown> = {}) =>
    make.insert("permission_sets", {
      id: newId(),
      org_id: orgId,
      kind: "role",
      name: `Set ${newId().slice(-8)}`,
      ...row,
    });
  const version = (set: Record<string, unknown>, row: Record<string, unknown> = {}) =>
    make.insert("permission_set_versions", {
      id: newId(),
      permission_set_id: set.id,
      org_id: set.org_id,
      version: 1,
      rules: JSON.stringify([{ effect: "allow" }]),
      summary: "Allow.",
      author_type: "system",
      ...row,
    });
  const orgVersion = async (orgId: unknown) =>
    Number(
      (await query("select version from core_platform.authz_versions where key = $1", [`org:${orgId}`]))[0]?.version ??
        0,
    );
  /** Runs a change in a transaction with the built-in sync's setting, as builtins.ts does. */
  const asSync = async (text: string, values: unknown[] = []) => {
    const client = await database().pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('core_platform.builtin_sync', 'on', true)");
      // As the built-in sync does, in a platform transaction, so the changed rows are sealed.
      await client.query("select set_config('core_platform.trust', 'on', true)");
      await client.query(TOUCHED_TABLE_SQL);
      await client.query(text, values);
      await sealTouched(drizzle(client) as never, await testTrust.keys());
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  };

  it("assigns an app_only role only for one App", async () => {
    const { org, user } = await make.member();
    const app = await make.app(org.id);
    const role = await make.role(org.id, { scope: "app_only" });
    expect(
      await outcome(
        make.roleAssignment({ org_id: org.id, role_id: role.id, principal_type: "user", user_id: user.id }),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "user",
          user_id: user.id,
          app_id: app.id,
        }),
      ),
    ).toBe("ok");
  });

  it("protects built-in roles, sets and policies except during the built-in sync", async () => {
    const role = await make.role(null, { builtin_key: `test:${newId().slice(-8)}`, scope: "app" });
    expect(await outcome(query("update core_platform.roles set name = 'Renamed' where id = $1", [role.id]))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(query("delete from core_platform.roles where id = $1", [role.id]))).toBe(PG.checkViolation);
    const set = await permissionSet(null, { builtin_key: `test:${newId().slice(-8)}` });
    expect(
      await outcome(query("update core_platform.permission_sets set name = 'Renamed' where id = $1", [set.id])),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        asSync("update core_platform.permission_sets set name = $2 where id = $1", [set.id, `Synced ${newId()}`]),
      ),
    ).toBe("ok");
    expect(
      await outcome(asSync("update core_platform.roles set description = 'Synced' where id = $1", [role.id])),
    ).toBe("ok");
  });

  it("keeps a built-in key only on built-ins, and guardrails in an org", async () => {
    const org = await make.org();
    expect(await outcome(make.role(org.id, { builtin_key: "custom:key" }))).toBe(PG.checkViolation);
    expect(await outcome(permissionSet(null))).toBe(PG.checkViolation);
    expect(await outcome(permissionSet(null, { kind: "guardrail", builtin_key: `x:${newId()}` }))).toBe(
      PG.checkViolation,
    );
  });

  it("makes versions and their generated policies append-only", async () => {
    const org = await make.org();
    const set = await permissionSet(org.id);
    const saved = await version(set);
    expect(
      await outcome(query("update core_platform.permission_set_versions set summary = 'x' where id = $1", [saved.id])),
    ).toBe(PG.checkViolation);
    expect(await outcome(query("delete from core_platform.permission_set_versions where id = $1", [saved.id]))).toBe(
      PG.checkViolation,
    );
    const policy = await make.policy(org.id, { permission_set_version_id: saved.id, rule_index: 0 });
    expect(
      await outcome(
        query("update core_platform.policies set cedar_text = 'forbid (principal, action, resource);' where id = $1", [
          policy.id,
        ]),
      ),
    ).toBe(PG.checkViolation);
    expect(await outcome(query("delete from core_platform.policies where id = $1", [policy.id]))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(version(set, { version: 2, rules: "[]" }))).toBe(PG.checkViolation);
    expect(await outcome(version(set, { version: 3, rolled_back_from: 3 }))).toBe(PG.checkViolation);
  });

  it("enforces same-org and kind rules for versions, policies and role links", async () => {
    const org = await make.org();
    const other = await make.org();
    const set = await permissionSet(org.id);
    expect(await outcome(version(set, { org_id: other.id }))).not.toBe("ok");
    const saved = await version(set);
    expect(await outcome(make.policy(other.id, { permission_set_version_id: saved.id, rule_index: 0 }))).toBe(
      PG.checkViolation,
    );
    expect(
      await outcome(make.policy(org.id, { permission_set_version_id: saved.id, rule_index: 1, kind: "template" })),
    ).toBe(PG.checkViolation);

    const role = await make.role(org.id);
    const link = (roleRow: Record<string, unknown>, setRow: Record<string, unknown>, orgId: unknown = roleRow.org_id) =>
      make.insert("role_permission_sets", { role_id: roleRow.id, permission_set_id: setRow.id, org_id: orgId });
    expect(await outcome(link(role, await permissionSet(other.id)))).toBe(PG.checkViolation);
    expect(await outcome(link(role, await permissionSet(org.id, { kind: "guardrail" })))).toBe(PG.checkViolation);
    expect(await outcome(link(role, await permissionSet(org.id, { removed_at: new Date() })))).toBe(PG.checkViolation);
    expect(await outcome(link(role, set, other.id))).toBe(PG.checkViolation);
    expect(await outcome(link(role, set))).toBe("ok");
    const builtinSet = await permissionSet(null, { builtin_key: `test:${newId().slice(-8)}` });
    expect(await outcome(link(role, builtinSet))).toBe("ok");
    const builtinRole = await make.role(null, { builtin_key: `test:${newId().slice(-8)}`, scope: "app" });
    expect(await outcome(link(builtinRole, await permissionSet(org.id)))).toBe(PG.checkViolation);
  });

  it("bumps the org's version for access changes only", async () => {
    const { org, user } = await make.member();
    const team = await make.team(org.id);
    const app = await make.app(org.id);
    const serviceAccount = await make.serviceAccount(org.id);
    const role = await make.role(org.id, { scope: "app" });
    const bumps = async (change: () => Promise<unknown>) => {
      const before = await orgVersion(org.id);
      await change();
      return (await orgVersion(org.id)) - before;
    };

    // Access changes bump.
    expect(await bumps(() => make.teamMember(team.id, org.id, user.id))).toBeGreaterThan(0);
    expect(
      await bumps(() =>
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "team",
          team_id: team.id,
          app_id: app.id,
        }),
      ),
    ).toBeGreaterThan(0);
    expect(
      await bumps(() =>
        query("update core_platform.roles set name = $2 where id = $1", [role.id, `Renamed ${newId()}`]),
      ),
    ).toBeGreaterThan(0);
    const set = await permissionSet(org.id);
    expect(await bumps(() => version(set))).toBeGreaterThan(0);
    expect(
      await bumps(() =>
        make.insert("role_permission_sets", { role_id: role.id, permission_set_id: set.id, org_id: org.id }),
      ),
    ).toBeGreaterThan(0);
    expect(
      await bumps(() => query("update core_platform.org_members set status = 'suspended' where org_id = $1", [org.id])),
    ).toBeGreaterThan(0);
    expect(
      await bumps(() => query("update core_platform.teams set removed_at = now() where id = $1", [team.id])),
    ).toBeGreaterThan(0);
    expect(
      await bumps(() => query("update core_platform.apps set removed_at = now() where id = $1", [app.id])),
    ).toBeGreaterThan(0);
    expect(
      await bumps(() =>
        query("update core_platform.service_accounts set status = 'disabled' where id = $1", [serviceAccount.id]),
      ),
    ).toBeGreaterThan(0);

    // Routine activity and unrelated columns don't (feature 003 updates these on every sign-in).
    expect(
      await bumps(() =>
        query("update core_platform.org_members set last_used_at = now(), last_sso_at = now() where org_id = $1", [
          org.id,
        ]),
      ),
    ).toBe(0);
    expect(
      await bumps(() => query("update core_platform.teams set name = $2 where id = $1", [team.id, `Team ${newId()}`])),
    ).toBe(0);
    expect(await bumps(() => query("update core_platform.apps set name = 'Renamed App' where id = $1", [app.id]))).toBe(
      0,
    );
    expect(
      await bumps(() =>
        query("update core_platform.service_accounts set description = 'x' where id = $1", [serviceAccount.id]),
      ),
    ).toBe(0);
  });

  it("stores backend credentials as hashes, unique by name among active ones", async () => {
    const prefix = `acb_${newId().slice(-8)}`;
    const credential = (row: Record<string, unknown> = {}) =>
      make.insert("backend_credentials", {
        id: newId(),
        name: "Compliance backend",
        key_prefix: `acb_${newId().slice(-8)}`,
        key_hash: `sha256:${newId()}${newId()}`,
        ...row,
      });
    expect(await outcome(credential({ key_prefix: prefix, key_hash: `${prefix}${newId()}${newId()}` }))).toBe(
      PG.checkViolation,
    );
    const first = await credential();
    expect(await outcome(credential())).toBe(PG.uniqueViolation);
    await query("update core_platform.backend_credentials set revoked_at = now() where id = $1", [first.id]);
    expect(await outcome(credential())).toBe("ok");
  });
});
