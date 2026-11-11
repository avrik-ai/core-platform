/**
 * The per-key request limit (008 task T015, FR-013a, research R6): 600 requests a minute per service account key,
 * counting short-lived tokens exchanged for it, refused with 429 and Retry-After before authorization, and the
 * refusals shown on the key.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { KEY_RATE_PER_MINUTE } from "../../../src/db/schema/constants.ts";
import { RateLimitedError } from "../../../src/server/api/errors.ts";
import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { assignRole } from "../../../src/server/authz/admin.ts";
import { createKey } from "../../../src/server/keys/keys.ts";
import { getServiceAccount } from "../../../src/server/keys/service-accounts.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestKeys, keysWorlds, makeServiceAccount, type TestKeys, useKey } from "./helpers.ts";

describe("the per-key request limit", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  const bearer = (value: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${value}` } });

  /** Makes `count` requests with the credential, a few at a time, and returns how many were limited. */
  async function requests(credential: string, count: number): Promise<number> {
    let limited = 0;
    for (let start = 0; start < count; start += 25) {
      const batch = Array.from({ length: Math.min(25, count - start) }, () =>
        authenticateRequest(setup.directory.auth, bearer(credential)).then(
          (identity) => expect(identity).not.toBeNull(),
          (error) => {
            if (!(error instanceof RateLimitedError)) throw error;
            limited++;
          },
        ),
      );
      await Promise.all(batch);
    }
    return limited;
  }

  /** Waits for the next minute when this one is nearly over, so a test's requests share one window. */
  async function freshMinute() {
    const [row] = await database().query<{ second: number }>("select extract(second from now())::float as second");
    const second = Number(row?.second ?? 0);
    if (second > 40) await new Promise((resolve) => setTimeout(resolve, (61 - second) * 1000));
  }

  async function keyed() {
    const { org, sales, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    await assignRole(ownerAccess, {
      roleId: builtInRole("platform:app-admin"),
      principal: { type: "service_account", id: account.id },
      appId: String(sales.id),
    });
    const created = await createKey(ownerAccess, account.id, { name: "Busy", days: 30 });
    return { org, ownerAccess, account, created };
  }

  const authorizationRows = async (orgId: unknown, actorId: string) => {
    const [row] = await database().query<{ count: number }>(
      "select count(*)::int as count from core_platform.audit_log where org_id = $1 and kind = 'authorization' and actor_id = $2",
      [orgId, actorId],
    );
    return Number(row?.count ?? 0);
  };

  it("passes 600 requests in a minute and refuses the 601st with 429 and Retry-After, unaudited", async () => {
    await freshMinute();
    const { org, ownerAccess, account, created } = await keyed();
    expect(await requests(created.key, KEY_RATE_PER_MINUTE)).toBe(0);

    const before = await authorizationRows(org.id, account.id);
    const refused = await useKey(setup, created.key, "GET", "/service-accounts");
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ error: "rate_limited", retryAfter: expect.any(Number) });
    const retryAfter = Number(refused.response.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect((refused.body as { retryAfter: number }).retryAfter).toBe(retryAfter);
    expect(await authorizationRows(org.id, account.id)).toBe(before);

    // Another key of the same service account has its own window.
    const other = await createKey(ownerAccess, account.id, { name: "Quiet", days: 30 });
    expect((await useKey(setup, other.key, "GET", "/service-accounts")).status).toBe(200);

    // The refusals show on the key: one so far, in the current hour.
    const summary = (await getServiceAccount(ownerAccess, account.id)).keys.find(
      (key) => key.id === created.summary.id,
    );
    const [hour] = await database().query<{ hour: Date }>("select date_trunc('hour', now()) as hour");
    expect(summary).toMatchObject({ refusedLast24h: 1, lastRefusedHour: hour?.hour.toISOString() });
    expect(await requests(created.key, 2)).toBe(2);
    const later = (await getServiceAccount(ownerAccess, account.id)).keys.find((key) => key.id === created.summary.id);
    expect(later?.refusedLast24h).toBe(3);
  });

  it("starts a new window at the next minute", async () => {
    await freshMinute();
    const { created } = await keyed();
    await database().query(
      "insert into core_platform.api_key_rate (key_id, window_start, count) values ($1, date_trunc('minute', now()), $2)",
      [created.summary.id, KEY_RATE_PER_MINUTE],
    );
    expect(await requests(created.key, 1)).toBe(1);
    // The database's clock moves on a minute: the stored window is now the previous one.
    await database().query(
      "update core_platform.api_key_rate set window_start = window_start - interval '1 minute' where key_id = $1",
      [created.summary.id],
    );
    expect(await requests(created.key, 1)).toBe(0);
    const [row] = await database().query<{ count: number; current: boolean }>(
      "select count, window_start = date_trunc('minute', now()) as current from core_platform.api_key_rate where key_id = $1",
      [created.summary.id],
    );
    expect(row).toEqual({ count: 1, current: true });
  });

  it("counts short-lived tokens exchanged for the key against its window", async () => {
    await freshMinute();
    const { created } = await keyed();
    const response = await setup.directory.auth.apiHandler.POST(
      new Request(`${BASE_URL}/api/core-platform/v1/auth/token`, {
        method: "POST",
        headers: { authorization: `Bearer ${created.key}`, "content-type": "application/json" },
        body: "{}",
      }),
    );
    const { token } = (await response.json()) as { token: string };
    expect(await requests(created.key, 300)).toBe(0);
    expect(await requests(token, 300)).toBe(0);
    const last = await useKey(setup, token, "GET", "/service-accounts");
    expect(last.status).toBe(429);
    expect(last.body).toMatchObject({ error: "rate_limited" });
  });

  it("doesn't limit personal tokens", async () => {
    const { org, owner } = await worlds.org();
    const personal = await createPersonalToken(
      { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
      {
        userId: String(owner.id),
        orgId: String(org.id),
        name: "Mine",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    await database().query(
      "insert into core_platform.api_key_rate (key_id, window_start, count) values ($1, date_trunc('minute', now()), 100000)",
      [personal.id],
    );
    expect(await requests(personal.token, 3)).toBe(0);
    const [row] = await database().query<{ count: number }>(
      "select count from core_platform.api_key_rate where key_id = $1",
      [personal.id],
    );
    expect(row?.count).toBe(100000);
  });
});
