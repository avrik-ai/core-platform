/**
 * Service account keys (008 task T013; US1 scenarios 3 to 6; FR-004 to FR-010): shown once, App limits, the refusal
 * to give access the admin doesn't hold, rotation with an overlap, revocation, derived status, the 10-key limit, and
 * requests acting as the service account.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { assignRole } from "../../../src/server/authz/admin.ts";
import { createKey, lifetimeOf, revokeKey, rotateKey } from "../../../src/server/keys/keys.ts";
import { getServiceAccount } from "../../../src/server/keys/service-accounts.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  builtInRole,
  code,
  createTestKeys,
  keysWorlds,
  makeServiceAccount,
  platformRule,
  storeSet,
  type TestKeys,
  useKey,
} from "./helpers.ts";

const DAY = 86_400_000;

describe("service account keys", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  const bearer = (key: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${key}` } });
  const works = async (key: string) => (await authenticateRequest(setup.directory.auth, bearer(key))) !== null;
  const giveRole = (access: Parameters<typeof assignRole>[0], id: string, role: string, appId: unknown = null) =>
    assignRole(access, {
      roleId: role,
      principal: { type: "service_account", id },
      appId: appId === null ? null : String(appId),
    });

  describe("creating", () => {
    it("returns the key once, never again, and records who made it (scenario 3)", async () => {
      const { org, sales, ownerAccess, owner } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      const created = await createKey(ownerAccess, account.id, { name: "Ingest", appId: String(sales.id), days: 90 });
      expect(created.key).toMatch(/^acp_[a-z0-9]{8}_[A-Za-z0-9]{32}$/);
      expect(created.summary).toMatchObject({
        name: "Ingest",
        prefix: created.key.slice(0, 12),
        appId: sales.id,
        appName: "Sales",
        status: "active",
        createdBy: owner.email,
        lastUsedAt: null,
        overlapEndsAt: null,
        refusedLast24h: 0,
      });
      const lifetime = new Date(String(created.summary.expiresAt)).getTime() - Date.now();
      expect(Math.abs(lifetime - 90 * DAY)).toBeLessThan(60_000);
      const details = await getServiceAccount(ownerAccess, account.id);
      expect(details.keys.map((key) => key.id)).toEqual([created.summary.id]);
      expect(JSON.stringify(details)).not.toContain(created.key.slice(13));
      const [row] = await database().query<{ created_by_type: string; created_by_id: string }>(
        "select created_by_type, created_by_id from core_platform.api_keys where id = $1",
        [created.summary.id],
      );
      expect(row).toEqual({ created_by_type: "user", created_by_id: owner.id });
      const [audit] = await database().query<{ details: Record<string, unknown> }>(
        "select details from core_platform.audit_log where org_id = $1 and action = 'platform:auth:api-key-created'",
        [org.id],
      );
      expect(audit?.details).toMatchObject({ name: "Ingest", prefix: created.summary.prefix });
      expect(JSON.stringify(audit)).not.toContain(created.key.slice(13));
    });

    it("accepts only the offered lifetimes, and limits an App's service account's keys to its App (FR-004)", async () => {
      const { sales, marketing, ownerAccess } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      for (const days of [0, 45, 366, 3650, -1]) {
        expect(await code(createKey(ownerAccess, account.id, { name: `K${days}`, days: days as 30 }))).toBe("invalid");
      }
      expect(await code(createKey(ownerAccess, account.id, { name: "Never" } as never))).toBe("invalid");
      const inApp = await makeServiceAccount(ownerAccess, { appId: sales.id });
      const limited = await createKey(ownerAccess, inApp.id, { name: "Default", days: 30 });
      expect(limited.summary.appId).toBe(sales.id);
      expect(
        await code(createKey(ownerAccess, inApp.id, { name: "Other", appId: String(marketing.id), days: 30 })),
      ).toBe("invalid");
      expect(await code(createKey(ownerAccess, account.id, { name: "Ingest", days: 30 }))).toBe("ok");
      expect(await code(createKey(ownerAccess, account.id, { name: "ingest", days: 30 }))).toBe("taken");
    });

    it("refuses the 11th usable key (FR-013)", async () => {
      const { ownerAccess } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      const made = [];
      for (let index = 0; index < 10; index++) {
        made.push(await createKey(ownerAccess, account.id, { name: `Key ${index}`, days: 30 }));
      }
      expect(await code(createKey(ownerAccess, account.id, { name: "Eleventh", days: 30 }))).toBe("limit");
      await revokeKey(ownerAccess, made[0]?.summary.id as string);
      expect(await code(createKey(ownerAccess, account.id, { name: "Eleventh", days: 30 }))).toBe("ok");
    });
  });

  describe("escalation (FR-005)", () => {
    it("refuses a User Admin with only platform:apikey:manage for a service account holding Org Admin", async () => {
      const { org, ownerAccess, as, userAdmin } = await worlds.org();
      const manager = as(await userAdmin());
      const powerful = await makeServiceAccount(ownerAccess);
      await giveRole(ownerAccess, powerful.id, builtInRole("platform:org-admin"));
      try {
        await createKey(manager, powerful.id, { name: "Nope", days: 30 });
        expect.unreachable();
      } catch (error) {
        const refused = error as { code: string; detail?: { missing?: unknown[] } };
        expect(refused.code).toBe("escalation");
        expect(refused.detail?.missing?.length).toBeGreaterThan(0);
      }
      const existing = await createKey(ownerAccess, powerful.id, { name: "Owner made", days: 30 });
      expect(await code(rotateKey(manager, existing.summary.id, { overlap: "1h" }))).toBe("escalation");

      // A service account holding less than the manager: allowed.
      const reader = await storeSet(database, setup.authz, org.id, { rules: [platformRule(["platform:user:read"])] });
      const modest = await makeServiceAccount(ownerAccess);
      await giveRole(ownerAccess, modest.id, reader.roleId as string);
      expect(await code(createKey(manager, modest.id, { name: "Fine", days: 30 }))).toBe("ok");
      const bare = await makeServiceAccount(manager);
      expect(await code(createKey(manager, bare.id, { name: "Fine", days: 30 }))).toBe("ok");
    });

    it("always lets an Org Owner create and rotate keys", async () => {
      const { ownerAccess } = await worlds.org();
      const powerful = await makeServiceAccount(ownerAccess);
      await giveRole(ownerAccess, powerful.id, builtInRole("platform:org-owner"));
      const created = await createKey(ownerAccess, powerful.id, { name: "Root", days: 30 });
      expect(await code(rotateKey(ownerAccess, created.summary.id, { overlap: "none" }))).toBe("ok");
    });
  });

  describe("rotating (FR-007)", () => {
    it("keeps both keys working through a 1d overlap, then refuses rotating the old one again", async () => {
      const { org, ownerAccess } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      const created = await createKey(ownerAccess, account.id, { name: "Deploy", days: 180 });
      const rotated = await rotateKey(ownerAccess, created.summary.id, { overlap: "1d" });
      expect(rotated.key).not.toBe(created.key);
      expect(rotated.summary).toMatchObject({ name: "Deploy", status: "active", appId: null });
      expect(rotated.old.status).toBe("overlap");
      const overlapEnds = new Date(String(rotated.old.expiresAt)).getTime();
      expect(Math.abs(overlapEnds - (Date.now() + DAY))).toBeLessThan(60_000);
      expect(rotated.old.overlapEndsAt).toBe(rotated.old.expiresAt);
      expect(await works(created.key)).toBe(true);
      expect(await works(rotated.key)).toBe(true);
      // The new key's lifetime equals the old one's.
      const lifetime = new Date(String(rotated.summary.expiresAt)).getTime() - Date.now();
      expect(Math.abs(lifetime - 180 * DAY)).toBeLessThan(60_000);

      try {
        await rotateKey(ownerAccess, created.summary.id, { overlap: "1d" });
        expect.unreachable();
      } catch (error) {
        expect((error as { code: string }).code).toBe("invalid");
        expect((error as Error).message).toContain(String(rotated.old.expiresAt));
      }
      // When the overlap ends, only the new key works.
      await database().query(
        "update core_platform.api_keys set expires_at = now() - interval '1 second' where id = $1",
        [created.summary.id],
      );
      expect(await works(created.key)).toBe(false);
      expect(await works(rotated.key)).toBe(true);
      const [audit] = await database().query<{ details: Record<string, unknown> }>(
        "select details from core_platform.audit_log where org_id = $1 and action = 'platform:auth:api-key-rotated'",
        [org.id],
      );
      expect(audit?.details).toMatchObject({ name: "Deploy", overlap: "1d", prefix: created.summary.prefix });
      expect(JSON.stringify(audit)).not.toContain(rotated.key.slice(13));
    });

    it("with no overlap, refuses the old key at once", async () => {
      const { ownerAccess } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      const created = await createKey(ownerAccess, account.id, { name: "Now", days: 30 });
      const rotated = await rotateKey(ownerAccess, created.summary.id, { overlap: "none" });
      expect(rotated.old.status).toBe("revoked");
      expect(await works(created.key)).toBe(false);
      expect(await works(rotated.key)).toBe(true);
      expect(await code(rotateKey(ownerAccess, created.summary.id, { overlap: "1h" }))).toBe("invalid");
      expect(await code(rotateKey(ownerAccess, rotated.summary.id, { overlap: "2d" as "1d" }))).toBe("invalid");
    });

    it("rotates two keys of one service account at once, and one of two rotations of the same key", async () => {
      const { ownerAccess } = await worlds.org();
      const account = await makeServiceAccount(ownerAccess);
      const a = await createKey(ownerAccess, account.id, { name: "A", days: 30 });
      const b = await createKey(ownerAccess, account.id, { name: "B", days: 30 });
      const both = await Promise.all([
        code(rotateKey(ownerAccess, a.summary.id, { overlap: "1h" })),
        code(rotateKey(ownerAccess, b.summary.id, { overlap: "1h" })),
      ]);
      expect(both).toEqual(["ok", "ok"]);

      const c = await createKey(ownerAccess, account.id, { name: "C", days: 30 });
      const same = await Promise.all([
        code(rotateKey(ownerAccess, c.summary.id, { overlap: "1h" })),
        code(rotateKey(ownerAccess, c.summary.id, { overlap: "1d" })),
      ]);
      expect(same.sort()).toEqual(["invalid", "ok"]);
      const [count] = await database().query<{ count: number }>(
        "select count(*)::int as count from core_platform.api_keys where service_account_id = $1 and name = 'C'",
        [account.id],
      );
      expect(count?.count).toBe(2);
    });

    it("rounds a key's lifetime to the nearest offered one", () => {
      const created = new Date("2026-01-01T00:00:00Z");
      const lasting = (days: number) => ({ createdAt: created, expiresAt: new Date(created.getTime() + days * DAY) });
      expect(lifetimeOf(lasting(30))).toBe(30);
      expect(lifetimeOf(lasting(100))).toBe(90);
      expect(lifetimeOf(lasting(364))).toBe(365);
      expect(lifetimeOf({ createdAt: created, expiresAt: null })).toBe(90);
    });
  });

  it("refuses a revoked key from the next request (scenario 6)", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const created = await createKey(ownerAccess, account.id, { name: "Leaked", days: 30 });
    // Authenticated, but not allowed to manage service accounts: not found.
    expect((await useKey(setup, created.key, "GET", "/service-accounts")).status).toBe(404);
    const revoked = await revokeKey(ownerAccess, created.summary.id);
    expect(revoked.status).toBe("revoked");
    const after = await useKey(setup, created.key, "GET", "/service-accounts");
    expect(after.status).toBe(401);
    expect(after.body).toMatchObject({ error: "unauthenticated" });
    expect(await code(revokeKey(ownerAccess, created.summary.id))).toBe("invalid");
    const actions = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and resource_id = $2 order by at",
      [org.id, created.summary.id],
    );
    expect(actions.map((row) => row.action)).toEqual([
      "platform:auth:api-key-created",
      "platform:auth:api-key-revoked",
    ]);
  });

  it("derives each status (FR-006)", async () => {
    const { sales, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const make = (name: string, appId?: unknown) =>
      createKey(ownerAccess, account.id, { name, days: 30, ...(appId ? { appId: String(appId) } : {}) });
    const active = await make("Active");
    const expiring = await make("Expiring");
    const expired = await make("Expired");
    const revoked = await make("Revoked");
    const rotated = await make("Rotated");
    const unusable = await make("Unusable", sales.id);
    await database().query("update core_platform.api_keys set expires_at = now() + interval '3 days' where id = $1", [
      expiring.summary.id,
    ]);
    await database().query("update core_platform.api_keys set expires_at = now() - interval '1 hour' where id = $1", [
      expired.summary.id,
    ]);
    await revokeKey(ownerAccess, revoked.summary.id);
    await rotateKey(ownerAccess, rotated.summary.id, { overlap: "7d" });
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [sales.id]);
    const statuses = Object.fromEntries(
      (await getServiceAccount(ownerAccess, account.id)).keys.map((key) => [
        `${key.name}${key.id === rotated.summary.id ? " (old)" : ""}`,
        key.status,
      ]),
    );
    expect(statuses).toEqual({
      Active: "active",
      Expiring: "expiring",
      Expired: "expired",
      Revoked: "revoked",
      "Rotated (old)": "overlap",
      Rotated: "active",
      Unusable: "unusable",
    });
    expect(active.summary.status).toBe("active");
    expect(await works(unusable.key)).toBe(false);
  });

  it("acts as the service account, naming the key in audit records (scenario 4, FR-010)", async () => {
    const { org, sales, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    await giveRole(ownerAccess, account.id, builtInRole("platform:app-admin"), sales.id);
    const created = await createKey(ownerAccess, account.id, { name: "Agent key", days: 30 });
    const listed = await useKey(setup, created.key, "GET", "/service-accounts");
    expect(listed.status).toBe(200);
    expect((listed.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([account.id]);
    const rows = await database().query<{ actor_type: string; actor_id: string; details: Record<string, unknown> }>(
      `select actor_type, actor_id, details from core_platform.audit_log
        where org_id = $1 and kind = 'authorization' and actor_id = $2`,
      [org.id, account.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.actor_type).toBe("service_account");
      expect(row.details).toMatchObject({ via: "api_key", key: { name: "Agent key", prefix: created.summary.prefix } });
    }
    const [used] = await database().query<{ last_used_at: Date | null }>(
      "select last_used_at from core_platform.api_keys where id = $1",
      [created.summary.id],
    );
    expect(used?.last_used_at).not.toBeNull();
  });
});
