/**
 * The daily key check (008 task T016, FR-011, research R7): one email per key 7 days before it expires, to org-wide
 * managers and the owning App's App Admins, never twice; a failed send is audited; old rate rows are cleaned up.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { checkExpiringKeys } from "../../../src/server/keys/expiry.ts";
import { createKey, rotateKey } from "../../../src/server/keys/keys.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, createTestKeys, keysWorlds, makeServiceAccount, type TestKeys } from "./helpers.ts";

describe("checkExpiringKeys", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database(), { paths: { serviceAccounts: "/{org}/admin/org/service-accounts" } });
    await setup.authz.syncBuiltIns();
  });

  const expiresIn = (keyId: string, days: number) =>
    database().query(
      `update core_platform.api_keys set expires_at = now() + make_interval(days => $2::int) where id = $1`,
      [keyId, days],
    );
  const sentTo = (subject: RegExp) =>
    setup.mail.sent.filter((message) => subject.test(message.subject)).map((message) => message.to);

  it("emails org-wide managers, and the owning App's App Admins, once per key", async () => {
    const world = await worlds.org();
    const { org, sales, marketing, owner, ownerAccess } = world;
    const orgAdmin = await world.orgAdmin();
    const salesAdmin = await world.appAdmin(sales);
    const marketingAdmin = await world.appAdmin(marketing);
    await world.member();

    const orgAccount = await makeServiceAccount(ownerAccess, { name: `Org bot ${org.id}` });
    const appAccount = await makeServiceAccount(ownerAccess, { name: `Sales bot ${org.id}`, appId: sales.id });
    const orgKey = await createKey(ownerAccess, orgAccount.id, { name: "Soon", days: 30 });
    const appKey = await createKey(ownerAccess, appAccount.id, { name: "Soon", days: 30 });
    const later = await createKey(ownerAccess, orgAccount.id, { name: "Later", days: 30 });
    const rotated = await createKey(ownerAccess, orgAccount.id, { name: "Rotated", days: 30 });
    await expiresIn(orgKey.summary.id, 5);
    await expiresIn(appKey.summary.id, 6);
    await expiresIn(later.summary.id, 10);
    await rotateKey(ownerAccess, rotated.summary.id, { overlap: "1h" });

    const result = await checkExpiringKeys(setup.keys);
    expect(result.warned).toBeGreaterThanOrEqual(2);
    const orgMail = sentTo(new RegExp(`for Org bot ${org.id}`));
    expect(orgMail.sort()).toEqual([owner.email, orgAdmin.email].map(String).sort());
    const appMail = sentTo(new RegExp(`for Sales bot ${org.id}`));
    expect(appMail.sort()).toEqual([owner.email, orgAdmin.email, salesAdmin.email].map(String).sort());
    expect(appMail).not.toContain(marketingAdmin.email);
    expect(sentTo(/^API key (Later|Rotated) for Org bot/).filter((to) => to === owner.email)).toEqual([]);

    const message = setup.mail.sent.find((sent) => sent.subject.includes(`Org bot ${org.id}`));
    expect(message?.text).toContain(orgKey.summary.prefix);
    expect(message?.links).toContain(`http://localhost:3100/${org.slug}/admin/org/service-accounts`);
    expect(message?.text).not.toContain(orgKey.key.slice(13));

    const sentBefore = setup.mail.sent.length;
    expect((await checkExpiringKeys(setup.keys)).warned).toBe(0);
    expect(setup.mail.sent.length).toBe(sentBefore);
    expect((await auditActions(database, org.id)).filter((a) => a === "platform:auth:api-key-expiry-warned")).toEqual([
      "platform:auth:api-key-expiry-warned",
      "platform:auth:api-key-expiry-warned",
    ]);
  });

  it("sends a warning a stopped check claimed, once its claim is 30 minutes old (code review P1 #15)", async () => {
    const { org, owner, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { name: `Stopped bot ${org.id}` });
    const key = await createKey(ownerAccess, account.id, { name: "Soon", days: 30 });
    await expiresIn(key.summary.id, 3);
    const claimedAgo = (minutes: number) =>
      database().query(
        "update core_platform.api_keys set expiry_warning_claimed_at = now() - make_interval(mins => $2::int) where id = $1",
        [key.summary.id, minutes],
      );
    const mine = () => sentTo(new RegExp(`for Stopped bot ${org.id}`));
    await claimedAgo(5);
    await checkExpiringKeys(setup.keys);
    expect(mine()).toEqual([]);
    await claimedAgo(31);
    await checkExpiringKeys(setup.keys);
    expect(mine()).toEqual([String(owner.email)]);
    await checkExpiringKeys(setup.keys);
    expect(mine()).toEqual([String(owner.email)]);
  });

  it("records a failed send, and doesn't send it again", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { name: `Failing bot ${org.id}` });
    const key = await createKey(ownerAccess, account.id, { name: "Soon", days: 30 });
    await expiresIn(key.summary.id, 2);
    setup.mail.failNext(1);
    const result = await checkExpiringKeys(setup.keys);
    expect(result.failed).toBe(1);
    const [failure] = await database().query<{ details: Record<string, unknown>; resource_id: string }>(
      `select details, resource_id from core_platform.audit_log
        where org_id = $1 and action = 'platform:auth:api-key-email-failed'`,
      [org.id],
    );
    expect(failure).toMatchObject({ resource_id: key.summary.id, details: { name: "Soon", failed: 1 } });
    expect((await checkExpiringKeys(setup.keys)).failed).toBe(0);
  });

  it("deletes rate rows older than 2 days and keeps recent ones", async () => {
    const { ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const old = await createKey(ownerAccess, account.id, { name: "Old", days: 30 });
    const recent = await createKey(ownerAccess, account.id, { name: "Recent", days: 30 });
    await database().query(
      `insert into core_platform.api_key_rate (key_id, window_start, count) values
         ($1, date_trunc('minute', now()) - interval '3 days', 5), ($2, date_trunc('minute', now()), 5)`,
      [old.summary.id, recent.summary.id],
    );
    await database().query(
      `insert into core_platform.api_key_refusals (key_id, hour, count) values
         ($1, date_trunc('hour', now()) - interval '3 days', 2), ($2, date_trunc('hour', now()), 1)`,
      [old.summary.id, recent.summary.id],
    );
    const result = await checkExpiringKeys(setup.keys);
    expect(result.cleaned).toBeGreaterThanOrEqual(2);
    const rates = await database().query<{ key_id: string }>(
      "select key_id from core_platform.api_key_rate where key_id = any($1::uuid[])",
      [[old.summary.id, recent.summary.id]],
    );
    expect(rates.map((row) => row.key_id)).toEqual([recent.summary.id]);
    const refusals = await database().query<{ key_id: string }>(
      "select key_id from core_platform.api_key_refusals where key_id = any($1::uuid[])",
      [[old.summary.id, recent.summary.id]],
    );
    expect(refusals.map((row) => row.key_id)).toEqual([recent.summary.id]);
  });
});
