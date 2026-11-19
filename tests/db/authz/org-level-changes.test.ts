/**
 * Who makes org-level changes (feature 013, task T044, FR-019, SC-006): Org Admin and Org Owner make the settings that
 * apply to the whole org (its settings, sign-in settings and license); every other built-in role gets not found for
 * them. Security Admin keeps roles, policies and the audit log, User Admin keeps users, teams and assignments, and
 * deleting the org, guardrail exemptions and granting beyond one's own access stay Org Owner's.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { authorizeRequest } from "../../../src/server/authz/access.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";

const ROLES = ["org-owner", "org-admin", "security-admin", "user-admin", "auditor"] as const;
type RoleKey = (typeof ROLES)[number];

/** The org-level changes of FR-019 that core-platform declares. */
const ORG_LEVEL = [
  "platform:settings:manage",
  "platform:org:manage",
  "platform:auth:manage",
  "platform:license:manage",
];
const OWNER_ONLY = ["platform:org:delete", "platform:guardrail:exempt", "platform:role:grant-any"];
const KEPT: Record<string, RoleKey[]> = {
  "platform:role:manage": ["org-owner", "org-admin", "security-admin"],
  "platform:policy:manage": ["org-owner", "org-admin", "security-admin"],
  "platform:audit:read": ["org-owner", "org-admin", "security-admin", "auditor"],
  "platform:user:manage": ["org-owner", "org-admin", "user-admin"],
  "platform:team:manage": ["org-owner", "org-admin", "user-admin"],
  "platform:role:assign": ["org-owner", "org-admin", "security-admin", "user-admin"],
};

describe("org-level changes", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestAuthz;
  const keys = {} as Record<RoleKey, string>;

  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    const org = await make.org();
    const admin = { db: authzInternalsOf(setup.authz).db, baseURL: BASE_URL };
    for (const role of ROLES) {
      const account = await make.serviceAccount(org.id);
      await assign({ org: org.id, role: builtInRole(`platform:${role}`), serviceAccount: account.id });
      keys[role] = (await createServiceAccountKey(admin, { serviceAccountId: String(account.id), name: role })).key;
    }
  });

  async function allowed(role: RoleKey, action: string): Promise<boolean> {
    const result = await authorizeRequest(
      setup.authz,
      new Request(`${BASE_URL}/api/org-level`, { headers: { authorization: `Bearer ${keys[role]}` } }),
      action,
      { type: "platform::Org" },
    );
    if (result instanceof Response) {
      expect(result.status).toBe(404);
      return false;
    }
    return true;
  }

  const holders = async (action: string) => {
    const held: RoleKey[] = [];
    for (const role of ROLES) if (await allowed(role, action)) held.push(role);
    return held;
  };

  it.each(ORG_LEVEL)("allows %s for Org Owner and Org Admin only", async (action) => {
    expect(await holders(action)).toEqual(["org-owner", "org-admin"]);
  });

  it.each(OWNER_ONLY)("keeps %s for Org Owner only", async (action) => {
    expect(await holders(action)).toEqual(["org-owner"]);
  });

  it.each(Object.entries(KEPT))("keeps %s for the roles that had it", async (action, roles) => {
    expect(await holders(action)).toEqual(roles);
  });
});
