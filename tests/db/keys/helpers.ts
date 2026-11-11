/**
 * Helpers for feature 008's service account and key tests (task T002): a keys object on a migrated test database,
 * the people the tests act as, a service account in one step, and calling the API with a key.
 */
import type { Access } from "../../../src/server/authz/access.ts";
import { type CorePlatformKeys, createCorePlatformKeys } from "../../../src/server/keys/create-keys.ts";
import { createServiceAccount } from "../../../src/server/keys/service-accounts.ts";
import { apiCall, type CallOptions } from "../api/call.ts";
import { storeSet } from "../authz/helpers.ts";
import { asUser, builtInRole, createTestDirectory, type TestDirectory, worlds } from "../directory/helpers.ts";
import type { TestDatabase } from "../helpers.ts";

export { asServiceAccount, decisionRecords, storeSet } from "../authz/helpers.ts";
export { asUser, auditActions, builtInRole, failingMailer } from "../directory/helpers.ts";

export type TestKeys = TestDirectory & { keys: CorePlatformKeys };

export function createTestKeys(
  database: TestDatabase,
  options: { paths?: { serviceAccounts?: string } } = {},
): TestKeys {
  const setup = createTestDirectory(database);
  const keys = createCorePlatformKeys(setup.directory, options.paths ? { paths: options.paths } : {});
  return { ...setup, keys };
}

/** A rule allowing platform actions on the Org, for custom roles. */
export const platformRule = (actions: string[], resourceType: "Org" | "App" = "Org") => ({
  effect: "allow" as const,
  module: "platform",
  resourceType,
  actions,
  scope: { kind: "assigned" as const },
  conditions: [],
});

/**
 * An org with two Apps (Sales and Marketing) and its Org Owner, and the people feature 008's tests act as: an Org
 * Admin, an App Admin of one App, a User Admin who also holds platform:apikey:manage through a custom role (but isn't
 * an Org Admin), an Auditor and a plain member.
 */
export function keysWorlds(database: () => TestDatabase, setup: () => TestKeys) {
  const { make, world, assign } = worlds(database);
  return {
    make,
    assign,
    async org() {
      const { org, user: owner, appA: sales, appB: marketing } = await world();
      await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: owner.id });
      const person = async (roles: { role: string; app?: unknown }[] = []) => {
        const someone = await make.user();
        await make.orgMember(org.id, someone.id);
        for (const entry of roles) {
          await assign({ org: org.id, role: entry.role, user: someone.id, app: entry.app });
        }
        return someone;
      };
      const as = (someone: Record<string, unknown>, appId?: unknown): Access =>
        asUser(setup().authz, someone, org.id, appId ? { appId: String(appId) } : {});
      const orgAdmin = () => person([{ role: builtInRole("platform:org-admin") }]);
      const appAdmin = (app: Record<string, unknown>) =>
        person([{ role: builtInRole("platform:app-admin"), app: app.id }]);
      const userAdmin = async () => {
        const custom = await storeSet(database, setup().authz, org.id, {
          rules: [platformRule(["platform:apikey:manage"])],
          name: "Key manager",
        });
        return person([{ role: builtInRole("platform:user-admin") }, { role: custom.roleId as string }]);
      };
      const auditor = () => person([{ role: builtInRole("platform:auditor") }]);
      const member = () => person();
      return {
        org,
        owner,
        sales,
        marketing,
        person,
        as,
        ownerAccess: as(owner),
        orgAdmin,
        appAdmin,
        userAdmin,
        auditor,
        member,
      };
    },
  };
}

let counter = 0;
export const uniqueName = (prefix = "Agent") => `${prefix} ${Date.now().toString(36)}${++counter}`;

/** Creates a service account, for the org or for one App. */
export function makeServiceAccount(access: Access, input: { name?: string; appId?: unknown } = {}) {
  return createServiceAccount(access, {
    name: input.name ?? uniqueName(),
    ...(input.appId ? { appId: String(input.appId) } : {}),
  });
}

/** Calls the API with `Authorization: Bearer <key>`, checking the answer against the route's description. */
export function useKey(
  setup: TestKeys,
  key: string,
  method: string,
  path: string,
  options: Omit<CallOptions, "token"> = {},
) {
  return apiCall(setup.directory.auth, method, path, { ...options, token: key });
}

/** The refusal code of a rejected promise, or "ok". */
export async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const coded = error as { code?: string };
    if (typeof coded.code === "string") return coded.code;
    throw error;
  }
}
