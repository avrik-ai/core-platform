/**
 * No credentials anywhere (006 task T017; FR-006, FR-007, SC-002): after connecting, testing and using accounts through
 * the simulated provider and through the AWS adapter over stub clients that return realistic keys, no stored field,
 * audit record, log line or route response other than cloudAccess's contains them, and external IDs appear only where
 * they belong.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { cloudAccess } from "../../../src/server/cloud/access.ts";
import { getCloudAccount, listCloudAccounts, testCloudAccount } from "../../../src/server/cloud/accounts.ts";
import { completeCloudConnection, startCloudConnection } from "../../../src/server/cloud/connections.ts";
import { awsProvider } from "../../../src/server/cloud/providers/aws.ts";
import { migratedDatabase } from "../helpers.ts";
import { cloudWorlds, createTestCloud, roleArn, type TestCloud } from "./helpers.ts";
import { randomBytes } from "node:crypto";

const DEPLOY = "demo:cloudaccount:deploy";
const KEY_PATTERN = /(AKIA|ASIA)[A-Z0-9]{16}/;

/** Fake STS and IAM clients answering like AWS, with fresh, realistic credentials each time. */
function stubAws(issued: string[]) {
  const client = () => ({
    async send(command: unknown) {
      const { name, input } = command as { name: string; input: Record<string, unknown> };
      if (name === "AssumeRole") {
        const accessKeyId = `ASIA${randomBytes(8).toString("hex").toUpperCase()}`;
        const secretAccessKey = randomBytes(30).toString("base64");
        const sessionToken = randomBytes(120).toString("base64");
        issued.push(accessKeyId, secretAccessKey, sessionToken);
        return {
          Credentials: {
            AccessKeyId: accessKeyId,
            SecretAccessKey: secretAccessKey,
            SessionToken: sessionToken,
            Expiration: new Date(Date.now() + Number(input.DurationSeconds ?? 900) * 1000),
          },
        };
      }
      if (name === "GetCallerIdentity") return { Account: "123456789012" };
      if (name === "Simulate") {
        return {
          EvaluationResults: (input.ActionNames as string[]).map((a) => ({
            EvalActionName: a,
            EvalDecision: "allowed",
          })),
        };
      }
      return {};
    },
  });
  return { sts: client, iam: client, s3: client };
}

describe("cloud credentials in storage, audit, logs and responses", () => {
  const database = migratedDatabase();
  const issued: string[] = [];
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);
  const logged: string[] = [];

  beforeAll(async () => {
    setup = createTestCloud(database(), {
      providers: [awsProvider({ principalArn: "arn:aws:iam::444444444444:role/console", clients: stubAws(issued) })],
    });
    await setup.authz.syncBuiltIns();
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg))).join(" "));
      });
    }
  });

  afterEach(() => {
    // Keep the spies for the whole file; nothing to restore between tests.
  });

  it("keeps every issued secret out of the database, audit log, logs and other responses", async () => {
    const { ownerAccess, member, as, sales } = await worlds.org();
    const editor = await member([{ role: "demo:editor", app: sales.id }]);
    const started = await startCloudConnection(ownerAccess, {
      provider: "aws",
      name: "Prod",
      expectedAccountId: "123456789012",
      scope: { kind: "org" },
    });
    const summary = await completeCloudConnection(ownerAccess, {
      connectionId: started.id,
      roleArn: roleArn("123456789012"),
    });
    const responses: unknown[] = [started, summary];
    responses.push(await testCloudAccount(ownerAccess, { accountId: summary.id }));
    responses.push(await listCloudAccounts(ownerAccess));
    responses.push(await getCloudAccount(ownerAccess, { accountId: summary.id }));
    const granted = await cloudAccess(as(editor, sales.id), {
      accountId: summary.id,
      action: DEPLOY,
      durationSeconds: 1800,
    });
    expect(granted.aws.accessKeyId).toMatch(KEY_PATTERN);
    expect(issued.length).toBeGreaterThanOrEqual(9);

    const columns = await database().query<{ table_name: string; column_name: string }>(`
      select table_name, column_name from information_schema.columns
       where table_schema = 'core_platform' and data_type in ('text', 'jsonb', 'ARRAY')`);
    for (const { table_name, column_name } of columns) {
      const [found] = await database().query(
        `select 1 from core_platform.${table_name} where ${column_name}::text ~ $1 limit 1`,
        [KEY_PATTERN.source],
      );
      expect(found, `${table_name}.${column_name} holds an AWS key`).toBeUndefined();
      for (const secret of issued) {
        const [hit] = await database().query(
          `select 1 from core_platform.${table_name} where strpos(${column_name}::text, $1) > 0 limit 1`,
          [secret],
        );
        expect(hit, `${table_name}.${column_name} holds an issued secret`).toBeUndefined();
      }
    }
    const text = JSON.stringify(responses) + logged.join("\n");
    expect(text).not.toMatch(KEY_PATTERN);
    for (const secret of issued) expect(text.includes(secret)).toBe(false);
  });

  it("shows the external ID only in its column, to managers, and in the connection's start record", async () => {
    const { org, ownerAccess, member, as, sales } = await worlds.org();
    const appAdmin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const started = await startCloudConnection(ownerAccess, {
      provider: "aws",
      name: "Prod",
      expectedAccountId: "123456789012",
      scope: { kind: "org" },
    });
    const summary = await completeCloudConnection(ownerAccess, {
      connectionId: started.id,
      roleArn: roleArn("123456789012"),
    });
    const asAdmin = await getCloudAccount(as(appAdmin, sales.id), { accountId: summary.id });
    expect(JSON.stringify(asAdmin)).not.toContain(started.externalId);
    expect(JSON.stringify(await listCloudAccounts(as(appAdmin, sales.id)))).not.toContain(started.externalId);
    const audit = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and strpos(details::text, $2) > 0",
      [org.id, started.externalId],
    );
    expect(audit.map((row) => row.action)).toEqual(["cloudaccount.connection_started"]);
  });
});
