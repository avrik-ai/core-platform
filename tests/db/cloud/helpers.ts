/**
 * Helpers for feature 006's integration tests (task T002): a cloud object with the simulated provider on a migrated
 * test database, people with the roles the tests need, and connecting an account in one step.
 */
import type { Access } from "../../../src/server/authz/access.ts";
import { completeCloudConnection, startCloudConnection } from "../../../src/server/cloud/connections.ts";
import { type CorePlatformCloud, createCorePlatformCloud } from "../../../src/server/cloud/create-cloud.ts";
import { cloudInternalsOf, settleBackground } from "../../../src/server/cloud/internals.ts";
import type { CloudProvider } from "../../../src/server/cloud/providers/provider.ts";
import { type CloudSimulator, simulatedAwsProvider } from "../../../src/server/cloud/providers/simulated.ts";
import { asUser, builtInRole, createTestDirectory, type TestDirectory, worlds } from "../directory/helpers.ts";
import type { TestDatabase } from "../helpers.ts";

export { asServiceAccount, decisionRecords } from "../authz/helpers.ts";
export { asUser, auditActions, builtInRole, worlds } from "../directory/helpers.ts";

export type TestCloud = TestDirectory & { cloud: CorePlatformCloud; simulator: CloudSimulator };

export function createTestCloud(
  database: TestDatabase,
  options: { providers?: CloudProvider[]; paths?: { accounts: string } } = {},
): TestCloud {
  const setup = createTestDirectory(database);
  const simulated = simulatedAwsProvider();
  const cloud = createCorePlatformCloud(setup.directory, {
    providers: options.providers ?? [simulated],
    ...(options.paths ? { paths: options.paths } : {}),
  });
  return { ...setup, cloud, simulator: simulated.simulator };
}

export const roleArn = (account: string, name = "avrik-access") => `arn:aws:iam::${account}:role/${name}`;

let accountCounter = 100_000;
/** A new 12-digit AWS account number. */
export const awsAccount = () => String(111_111_000_000 + ++accountCounter + Math.floor(Math.random() * 1000) * 1000);

/** An org with two Apps (Sales and Marketing), its Org Owner, and a function to add members with roles. */
export function cloudWorlds(database: () => TestDatabase, setup: () => TestCloud) {
  const { make, world, assign } = worlds(database);
  return {
    make,
    assign,
    async org() {
      const { org, user, appA: sales, appB: marketing } = await world();
      await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
      await database().query(`update core_platform.apps set enabled_modules = '["demo"]' where org_id = $1`, [org.id]);
      const member = async (roles: { role: string; app?: unknown }[] = []) => {
        const person = await make.user();
        await make.orgMember(org.id, person.id);
        for (const entry of roles) {
          await assign({ org: org.id, role: builtInRole(entry.role), user: person.id, app: entry.app });
        }
        return person;
      };
      const as = (person: Record<string, unknown>, appId?: unknown): Access =>
        asUser(setup().authz, person, org.id, appId ? { appId: String(appId) } : {});
      return { org, owner: user, sales, marketing, member, as, ownerAccess: as(user) };
    },
  };
}

/** Starts and completes a simulated AWS connection. */
export async function connectAccount(
  access: Access,
  input: {
    name?: string;
    account?: string;
    role?: string;
    scope?: { kind: "org" } | { kind: "apps"; appIds: string[] };
    defaultRegion?: string | null;
    allowedRegions?: string[];
  } = {},
) {
  const account = input.account ?? awsAccount();
  const setup = await startCloudConnection(access, {
    provider: "aws",
    name: input.name ?? `Account ${account.slice(-4)}`,
    expectedAccountId: account,
    scope: input.scope ?? { kind: "org" },
    ...(input.defaultRegion !== undefined ? { defaultRegion: input.defaultRegion } : {}),
    ...(input.allowedRegions ? { allowedRegions: input.allowedRegions } : {}),
  });
  const summary = await completeCloudConnection(access, {
    connectionId: setup.id,
    roleArn: roleArn(account, input.role),
  });
  return { setup, summary, account };
}

export const settle = (setup: TestCloud) => settleBackground(cloudInternalsOf(setup.cloud));
