/**
 * Connecting accounts (006 task T016; US1, FR-001 to FR-007, FR-020): starting connections with their own external
 * IDs, every refusal, expiry and restarts, reconnecting, limits, audit, and who may do it.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { disconnectCloudAccount } from "../../../src/server/cloud/accounts.ts";
import {
  completeCloudConnection,
  deleteCloudConnection,
  getCloudConnection,
  restartCloudConnection,
  startCloudConnection,
} from "../../../src/server/cloud/connections.ts";
import { createCorePlatformCloud } from "../../../src/server/cloud/create-cloud.ts";
import { CloudConnectionError } from "../../../src/server/cloud/errors.ts";
import { storeSet } from "../authz/helpers.ts";
import { createTestDirectory } from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  auditActions,
  awsAccount,
  cloudWorlds,
  connectAccount,
  createTestCloud,
  roleArn,
  type TestCloud,
} from "./helpers.ts";

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError || error instanceof CloudConnectionError) return error.code;
    throw error;
  }
};

describe("connecting cloud accounts", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  it("starts a connection with its own external ID, template and steps", async () => {
    const { org, ownerAccess, sales, marketing } = await worlds.org();
    const first = await startCloudConnection(ownerAccess, {
      provider: "aws",
      name: "Prod",
      expectedAccountId: "111111111111",
      scope: { kind: "apps", appIds: [String(sales.id), String(marketing.id)] },
      defaultRegion: "eu-west-1",
    });
    const second = await startCloudConnection(ownerAccess, { provider: "aws", name: "Dev", scope: { kind: "org" } });
    expect(first.externalId).toMatch(/^avrik-[a-z2-7]{26}$/);
    expect(second.externalId).not.toBe(first.externalId);
    expect(first.status).toBe("pending");
    expect(first.scope).toEqual({
      kind: "apps",
      apps: expect.arrayContaining([expect.objectContaining({ id: String(sales.id) })]),
    });
    expect(first.oneClickUrl).toBeNull();
    expect(first.instructions[0]).toMatch(/Upload a template file/);
    expect(JSON.parse(first.template.body).Resources.AccessRole.Properties.Policies).toHaveLength(2);
    expect(first.grants.map((grant) => grant.module)).toEqual([null, "demo"]);
    expect(new Date(first.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(await auditActions(database, org.id)).toEqual(expect.arrayContaining(["cloudaccount.connection_started"]));
    expect((await getCloudConnection(ownerAccess, { connectionId: first.id })).externalId).toBe(first.externalId);
  });

  it("refuses Apps from another org, a bad region choice, and installations without a provider", async () => {
    const { ownerAccess } = await worlds.org();
    const other = await worlds.org();
    expect(
      await code(
        startCloudConnection(ownerAccess, {
          provider: "aws",
          name: "X",
          scope: { kind: "apps", appIds: [String(other.sales.id)] },
        }),
      ),
    ).toBe("invalid");
    expect(
      await code(
        startCloudConnection(ownerAccess, {
          provider: "aws",
          name: "X",
          scope: { kind: "org" },
          defaultRegion: "us-east-1",
          allowedRegions: ["eu-west-1"],
        }),
      ),
    ).toBe("invalid");
    const bare = createTestDirectory(database());
    createCorePlatformCloud(bare.directory, { providers: [] });
    const { org, owner } = await worlds.org();
    expect(
      await code(
        startCloudConnection(asUser(bare.authz, owner, org.id), { provider: "aws", name: "X", scope: { kind: "org" } }),
      ),
    ).toBe("provider-not-configured");
  });

  it("connects through the role, recording who connected it and how it's reached", async () => {
    const { org, owner, ownerAccess, sales } = await worlds.org();
    const account = awsAccount();
    const { summary, setup: started } = await connectAccount(ownerAccess, {
      name: "Prod",
      account,
      scope: { kind: "apps", appIds: [String(sales.id)] },
    });
    expect(summary).toMatchObject({
      name: "Prod",
      providerAccountId: account,
      status: "connected",
      simulated: true,
      connectedBy: { id: String(owner.id) },
      scope: { kind: "apps", apps: [{ id: String(sales.id), removed: false }] },
      lastCheck: { trigger: "connect", outcome: "ok" },
    });
    const [row] = await database().query(
      "select credential_ref, app_id, scope from core_platform.cloud_accounts where id = $1",
      [summary.id],
    );
    expect(row).toEqual({ credential_ref: `connection:${started.id}`, app_id: null, scope: "apps" });
    const [connection] = await database().query(
      "select status, role_ref, account_id from core_platform.cloud_connections where id = $1",
      [started.id],
    );
    expect(connection).toEqual({ status: "completed", role_ref: roleArn(account), account_id: summary.id });
    expect(await auditActions(database, org.id)).toEqual(expect.arrayContaining(["cloudaccount.connected"]));
  });

  it("refuses malformed roles, AWS's refusals, the wrong account, duplicates and outages, recording each", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = awsAccount();
    const start = (expected?: string) =>
      startCloudConnection(ownerAccess, {
        provider: "aws",
        name: `Try ${Math.random().toString(36).slice(2, 8)}`,
        ...(expected ? { expectedAccountId: expected } : {}),
        scope: { kind: "org" },
      });
    const complete = (id: string, arn: string, confirmAccountId?: string) =>
      completeCloudConnection(ownerAccess, {
        connectionId: id,
        roleArn: arn,
        ...(confirmAccountId ? { confirmAccountId } : {}),
      });
    const pending = await start(account);
    expect(await code(complete(pending.id, "avrik-access"))).toBe("malformed_role");
    for (const name of ["missing-role", "untrusted-role", "wrong-id-role"]) {
      const error = await complete(pending.id, roleArn(account, name)).catch((caught) => caught);
      expect(error).toBeInstanceOf(CloudConnectionError);
      expect(error.code).toBe("refused");
      expect(error.message).toMatch(/trust policy/);
    }
    expect(await code(complete(pending.id, roleArn(awsAccount())))).toBe("wrong_account");
    expect(await code(complete(pending.id, roleArn(account, "offline-role")))).toBe("unreachable");
    const [stored] = await database().query("select last_error from core_platform.cloud_connections where id = $1", [
      pending.id,
    ]);
    expect(stored?.last_error).toMatchObject({ code: "unreachable" });

    // No expected account: the reached account is confirmed first.
    const unnamed = await start();
    const asked = await complete(unnamed.id, roleArn(account)).catch((caught) => caught);
    expect(asked.code).toBe("confirm_account");
    expect(asked.detail.reachedAccountId).toBe(account);
    await complete(unnamed.id, roleArn(account), account);

    const again = await start(account);
    const duplicate = await complete(again.id, roleArn(account)).catch((caught) => caught);
    expect(duplicate.code).toBe("already_connected");
    expect(duplicate.message).toMatch(new RegExp(unnamed.name));
    const actions = await auditActions(database, org.id);
    expect(actions.filter((action) => action === "cloudaccount.connection_failed").length).toBeGreaterThanOrEqual(6);
  });

  it("expires pending connections after 7 days, restarts them with a new external ID, and deletes them", async () => {
    const { ownerAccess } = await worlds.org();
    const pending = await startCloudConnection(ownerAccess, { provider: "aws", name: "Old", scope: { kind: "org" } });
    await database().query(
      "update core_platform.cloud_connections set expires_at = now() - interval '1 minute' where id = $1",
      [pending.id],
    );
    expect((await getCloudConnection(ownerAccess, { connectionId: pending.id })).status).toBe("expired");
    expect(
      await code(completeCloudConnection(ownerAccess, { connectionId: pending.id, roleArn: roleArn(awsAccount()) })),
    ).toBe("invalid");
    const restarted = await restartCloudConnection(ownerAccess, { connectionId: pending.id });
    expect(restarted.externalId).not.toBe(pending.externalId);
    expect(restarted.status).toBe("pending");
    expect(await code(getCloudConnection(ownerAccess, { connectionId: pending.id }))).toBe("ok");
    expect(await code(restartCloudConnection(ownerAccess, { connectionId: pending.id }))).toBe("not-found");
    await deleteCloudConnection(ownerAccess, { connectionId: restarted.id });
    expect(await code(deleteCloudConnection(ownerAccess, { connectionId: restarted.id }))).toBe("not-found");
  });

  it("reconnects a disconnected account with a new external ID, keeping its history", async () => {
    const { ownerAccess } = await worlds.org();
    const account = awsAccount();
    const { summary, setup: first } = await connectAccount(ownerAccess, { name: "Prod", account });
    await disconnectCloudAccount(ownerAccess, { accountId: summary.id, base: summary.base, confirmName: "Prod" });
    const again = await startCloudConnection(ownerAccess, {
      provider: "aws",
      name: "Prod",
      expectedAccountId: account,
      scope: { kind: "org" },
      accountId: summary.id,
    });
    expect(again.externalId).not.toBe(first.externalId);
    const reconnected = await completeCloudConnection(ownerAccess, {
      connectionId: again.id,
      roleArn: roleArn(account),
    });
    expect(reconnected.id).toBe(summary.id);
    expect(reconnected.status).toBe("connected");
    const connections = await database().query(
      "select id from core_platform.cloud_connections where account_id = $1 order by created_at",
      [summary.id],
    );
    expect(connections.map((row) => row.id)).toEqual([first.id, again.id]);
  });

  it("limits pending connections to 50 and connected accounts to 500", async () => {
    const { org, owner, ownerAccess } = await worlds.org();
    for (let index = 0; index < 50; index++) {
      await database().query(
        `insert into core_platform.cloud_connections (org_id, id, provider, name, scope, role_external_id, expires_at, created_by)
         values ($1, gen_random_uuid(), 'aws', $2, 'org', $3, now() + interval '7 days', $4)`,
        [org.id, `P${index}`, `avrik-${"a".repeat(24)}${B32[index >> 5]}${B32[index & 31]}`, owner.id],
      );
    }
    expect(
      await code(startCloudConnection(ownerAccess, { provider: "aws", name: "One more", scope: { kind: "org" } })),
    ).toBe("limit");
    const other = await worlds.org();
    const pending = await startCloudConnection(other.ownerAccess, {
      provider: "aws",
      name: "Last",
      scope: { kind: "org" },
    });
    await database().query(
      `insert into core_platform.cloud_accounts (id, org_id, provider, external_id, name, credential_ref, status)
       select gen_random_uuid(), $1, 'aws', lpad(n::text, 12, '0'), 'A' || n, 'connection:x', 'connected' from generate_series(1, 500) n`,
      [other.org.id],
    );
    expect(
      await code(
        completeCloudConnection(other.ownerAccess, {
          connectionId: pending.id,
          roleArn: roleArn("111111111111"),
        }).catch(async (error) => {
          if (error instanceof CloudConnectionError && error.code === "confirm_account") {
            return completeCloudConnection(other.ownerAccess, {
              connectionId: pending.id,
              roleArn: roleArn("111111111111"),
              confirmAccountId: "111111111111",
            });
          }
          throw error;
        }),
      ),
    ).toBe("limit");
  });

  it("is not found for App Admins, Auditors, and App-level managers of cloud accounts", async () => {
    const { org, sales, member, as } = await worlds.org();
    const appAdmin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const auditor = await member([{ role: "platform:auditor" }]);
    const appCloudAdmin = await member();
    const custom = await storeSet(database, setup.authz, org.id, {
      rules: [
        {
          effect: "allow",
          module: "platform",
          resourceType: "App",
          actions: ["platform:cloudaccount:manage", "platform:cloudaccount:read"],
          scope: { kind: "assigned" },
          conditions: [],
        },
      ],
    });
    await worlds.assign({ org: org.id, role: custom.roleId as string, user: appCloudAdmin.id, app: sales.id });
    for (const person of [appAdmin, auditor, appCloudAdmin]) {
      const access = as(person, sales.id);
      expect(await code(startCloudConnection(access, { provider: "aws", name: "X", scope: { kind: "org" } }))).toBe(
        "not-found",
      );
      expect(await code(getCloudConnection(access, { connectionId: "00000000-0000-0000-0000-000000000000" }))).toBe(
        "not-found",
      );
      expect(
        await code(
          completeCloudConnection(access, { connectionId: "00000000-0000-0000-0000-000000000000", roleArn: "x" }),
        ),
      ).toBe("not-found");
    }
  });
});
