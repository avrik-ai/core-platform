/**
 * Checking accounts (006 task T023; US2, FR-009 to FR-011, research R6, R7, R14): test outcomes and warnings, the rate
 * limit, history, scheduled and stale checks, status changes, and failure and recovery emails.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { listCloudAccounts, testCloudAccount } from "../../../src/server/cloud/accounts.ts";
import { checkCloudAccounts } from "../../../src/server/cloud/checks.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  auditActions,
  awsAccount,
  cloudWorlds,
  connectAccount,
  createTestCloud,
  roleArn,
  settle,
  type TestCloud,
} from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("checking cloud accounts", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    // Org-relative, as createConsole mounts it (feature 007), so the email's link names the org.
    setup = createTestCloud(database(), { paths: { accounts: "/{org}/admin/cloud/accounts" } });
    await setup.authz.syncBuiltIns();
  });

  const status = async (id: string) =>
    (
      await database().query(
        "select status, status_reason, failing_since from core_platform.cloud_accounts where id = $1",
        [id],
      )
    )[0];

  it("reports each outcome, warning by module, and moves failing accounts to error", async () => {
    const { ownerAccess, sales } = await worlds.org();
    const account = awsAccount();
    const { summary } = await connectAccount(ownerAccess, {
      account,
      scope: { kind: "apps", appIds: [String(sales.id)] },
    });
    const arn = roleArn(account);
    expect((await testCloudAccount(ownerAccess, { accountId: summary.id })).outcome).toBe("ok");

    setup.simulator.setRole(arn, { kind: "ok", missing: ["cloudformation:CreateStack"] });
    const warned = await testCloudAccount(ownerAccess, { accountId: summary.id });
    expect(warned).toMatchObject({
      outcome: "ok_with_warnings",
      warnings: [{ module: "demo", kind: "missing_permission", action: "cloudformation:CreateStack" }],
    });
    expect((await status(summary.id))?.status).toBe("connected");

    setup.simulator.setRole(arn, { kind: "unreachable" });
    expect((await testCloudAccount(ownerAccess, { accountId: summary.id })).outcome).toBe("unreachable");
    expect((await status(summary.id))?.status).toBe("connected");

    setup.simulator.setRole(arn, { kind: "refused" });
    const refused = await testCloudAccount(ownerAccess, { accountId: summary.id });
    expect(refused.outcome).toBe("refused");
    expect(await status(summary.id)).toMatchObject({
      status: "error",
      status_reason: expect.stringMatching(/refused/),
    });
    expect((await status(summary.id))?.failing_since).toBeInstanceOf(Date);

    setup.simulator.setRole(arn, { kind: "ok" });
    expect((await testCloudAccount(ownerAccess, { accountId: summary.id })).outcome).toBe("ok");
    expect(await status(summary.id)).toMatchObject({ status: "connected", status_reason: null, failing_since: null });
  });

  it("checks the modules on in the account's Apps, or the org's entitled modules for org-wide accounts", async () => {
    const { ownerAccess, sales, marketing } = await worlds.org();
    await database().query("update core_platform.apps set enabled_modules = '[]' where id = $1", [marketing.id]);
    const limited = awsAccount();
    const { summary } = await connectAccount(ownerAccess, {
      account: limited,
      role: "partial-role",
      scope: { kind: "apps", appIds: [String(marketing.id)] },
    });
    expect((await testCloudAccount(ownerAccess, { accountId: summary.id })).warnings).toEqual([]);
    const wide = awsAccount();
    const { summary: shared } = await connectAccount(ownerAccess, { account: wide, role: "partial-role" });
    expect((await testCloudAccount(ownerAccess, { accountId: shared.id })).warnings).toEqual([
      expect.objectContaining({ module: "demo", action: "cloudformation:CreateStack" }),
    ]);
    void sales;
  });

  it("warns when the role can't be checked or the default region is off", async () => {
    const { ownerAccess } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess, { role: "nocheck-role" });
    expect((await testCloudAccount(ownerAccess, { accountId: summary.id })).warnings).toEqual([
      expect.objectContaining({ kind: "unchecked" }),
    ]);
    const { summary: regional } = await connectAccount(ownerAccess, {
      role: "region-off-role",
      defaultRegion: "ap-east-1",
    });
    expect(regional.lastCheck?.warnings).toEqual([
      expect.objectContaining({ kind: "region_disabled", region: "ap-east-1" }),
    ]);
  });

  it("limits tests to 10 a minute and keeps the newest 50 checks", async () => {
    const { ownerAccess } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess);
    for (let index = 0; index < 10; index++) await testCloudAccount(ownerAccess, { accountId: summary.id });
    expect(await code(testCloudAccount(ownerAccess, { accountId: summary.id }))).toBe("limit");
    await database().query(
      `insert into core_platform.cloud_account_checks (id, org_id, account_id, trigger, outcome, duration_ms, created_at)
       select gen_random_uuid(), org_id, id, 'scheduled', 'ok', 1, now() - interval '1 day' from core_platform.cloud_accounts,
         generate_series(1, 60) where id = $1`,
      [summary.id],
    );
    await database().query(
      "update core_platform.cloud_account_checks set created_at = now() - interval '2 minutes' where account_id = $1",
      [summary.id],
    );
    await testCloudAccount(ownerAccess, { accountId: summary.id });
    const [count] = await database().query(
      "select count(*)::int as n from core_platform.cloud_account_checks where account_id = $1",
      [summary.id],
    );
    expect(count?.n).toBe(50);
  });

  it("checks due accounts on a schedule, oldest first, skipping orgs scheduled for deletion", async () => {
    const { ownerAccess, org } = await worlds.org();
    const { summary: due } = await connectAccount(ownerAccess);
    const { summary: fresh } = await connectAccount(ownerAccess);
    await database().query(
      "update core_platform.cloud_accounts set last_checked_at = now() - interval '2 days' where id = $1",
      [due.id],
    );
    const result = await checkCloudAccounts(setup.cloud, { orgId: String(org.id) });
    expect(result).toEqual({ checked: 1, failed: 0, recovered: 0, unreachable: 0 });
    void fresh;
    const gone = await worlds.org();
    const { summary: removed } = await connectAccount(gone.ownerAccess);
    await database().query("update core_platform.cloud_accounts set last_checked_at = null where id = $1", [
      removed.id,
    ]);
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [gone.org.id]);
    expect((await checkCloudAccounts(setup.cloud, { orgId: String(gone.org.id) })).checked).toBe(0);
  });

  it("starts background checks for up to 5 stale accounts when the list is opened", async () => {
    const { ownerAccess } = await worlds.org();
    const ids: string[] = [];
    for (let index = 0; index < 7; index++) ids.push((await connectAccount(ownerAccess)).summary.id);
    await database().query(
      "update core_platform.cloud_accounts set last_checked_at = now() - interval '3 days' where id = any($1::uuid[])",
      [ids],
    );
    await listCloudAccounts(ownerAccess);
    await settle(setup);
    const rows = await database().query(
      "select count(*)::int as n from core_platform.cloud_accounts where id = any($1::uuid[]) and last_checked_at > now() - interval '1 hour'",
      [ids],
    );
    expect(rows[0]?.n).toBe(5);
  });

  it("emails the org's cloud admins once on failure and once on recovery, and audits status changes", async () => {
    const { org, ownerAccess, member, owner } = await worlds.org();
    const cloudAdmin = await member([{ role: "platform:cloud-admin" }]);
    const appLevel = await member([{ role: "platform:app-admin", app: (await worlds.make.app(org.id)).id }]);
    const suspended = await member([{ role: "platform:cloud-admin" }]);
    await database().query("update core_platform.org_members set status = 'suspended' where user_id = $1", [
      suspended.id,
    ]);
    const account = awsAccount();
    const { summary } = await connectAccount(ownerAccess, { account, name: "Prod" });
    const before = setup.mail.sent.length;
    setup.simulator.setRole(roleArn(account), { kind: "refused" });
    await checkCloudAccounts(setup.cloud, { orgId: String(org.id), olderThanHours: 0 });
    await checkCloudAccounts(setup.cloud, { orgId: String(org.id), olderThanHours: 0 });
    const failures = setup.mail.sent.slice(before);
    expect(failures.map((mail) => mail.to).sort()).toEqual([String(cloudAdmin.email), String(owner.email)].sort());
    expect(failures[0]?.subject).toMatch(/Prod stopped working/);
    expect(failures[0]?.text).toContain(`/${org.slug}/admin/cloud/accounts`);
    expect(failures.some((mail) => mail.to === appLevel.email || mail.to === suspended.email)).toBe(false);

    setup.simulator.setRole(roleArn(account), { kind: "ok" });
    await checkCloudAccounts(setup.cloud, { orgId: String(org.id), olderThanHours: 0 });
    const recoveries = setup.mail.sent.slice(before + failures.length);
    expect(recoveries).toHaveLength(2);
    expect(recoveries[0]?.subject).toMatch(/works again/);

    // A second failure the same day sends nothing.
    setup.simulator.setRole(roleArn(account), { kind: "refused" });
    await checkCloudAccounts(setup.cloud, { orgId: String(org.id), olderThanHours: 0 });
    expect(setup.mail.sent.length).toBe(before + failures.length + recoveries.length);

    const changes = await database().query(
      "select actor_type, details from core_platform.audit_log where org_id = $1 and action = 'cloudaccount.status_changed' order by at",
      [org.id],
    );
    expect(changes.map((row) => [row.actor_type, (row.details as { to: string }).to])).toEqual([
      ["system", "error"],
      ["system", "connected"],
      ["system", "error"],
    ]);
    const lookups = await database().query(
      "select actor_type, details from core_platform.audit_log where org_id = $1 and kind = 'authorization' and details->>'purpose' like 'cloud account failure%'",
      [org.id],
    );
    expect(lookups.length).toBeGreaterThanOrEqual(2);
    expect(lookups[0]?.actor_type).toBe("system");
    void summary;
  });

  it("records a failed send and still changes the status", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = awsAccount();
    const { summary } = await connectAccount(ownerAccess, { account });
    setup.mail.failNext(5);
    setup.simulator.setRole(roleArn(account), { kind: "refused" });
    await checkCloudAccounts(setup.cloud, { orgId: String(org.id), olderThanHours: 0 });
    expect((await status(summary.id))?.status).toBe("error");
    expect(await auditActions(database, org.id)).toEqual(expect.arrayContaining(["cloudaccount.email_failed"]));
  });

  it("is not found for people who can't manage cloud accounts for the whole org", async () => {
    const { ownerAccess, sales, member, as } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess);
    const appAdmin = await member([{ role: "platform:app-admin", app: sales.id }]);
    expect(await code(testCloudAccount(as(appAdmin, sales.id), { accountId: summary.id }))).toBe("not-found");
  });
});
