/**
 * Rule kinds through the platform (feature 012, US3, task T041): saving a rule whose condition kind isn't registered
 * is refused, naming it; the definition lists the registered kinds with their fields; a saved condition decides access
 * and is named in the simulator's summary; and a console without the kinds still serves the stored set, failing closed.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createRole, savePermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { definitionView } from "../../../src/server/authz/routes.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { createTestAuth } from "../auth/helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  demoRule,
  internals,
  project,
  type TestAuthz,
  worlds,
} from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

describe("rule kinds through the platform", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  async function owner() {
    const base = await world();
    await assign({ org: base.org.id, role: builtInRole("platform:org-owner"), user: base.user.id });
    return { ...base, access: asUser(setup.authz, base.user, base.org.id) };
  }

  it("lists the registered kinds and their fields in the definition", () => {
    const kinds = definitionView(internals(setup.authz)).ruleKinds;
    expect(kinds.map((kind) => kind.kind)).toEqual(["match", "label", "owner"]);
    expect(kinds[0]?.fields).toEqual([
      { name: "name", label: "Attribute", type: "attribute" },
      { name: "values", label: "Values", type: "values" },
    ]);
  });

  it("refuses a condition kind no extension registers", async () => {
    const { access } = await owner();
    await expect(
      savePermissionSet(access, {
        kind: "role",
        name: "Spaceships",
        rules: [demoRule({ conditions: [{ kind: "spaceship" }] })],
        baseVersion: null,
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("spaceship isn't an available condition"),
    });
  });

  it("decides by a saved condition, and fails closed in a console without the kinds", async () => {
    const { access, org, appA } = await owner();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const set = await savePermissionSet(access, {
      kind: "role",
      name: "Read sandbox projects",
      rules: [demoRule({ conditions: [{ kind: "match", name: "environment", values: ["sandbox"] }] })],
      baseVersion: null,
    });
    const role = await createRole(access, { name: "Sandbox reader", scope: "app", permissionSetIds: [set.id] });
    await assign({ org: org.id, role: role.id, user: member.id });
    const reader = asUser(setup.authz, member, org.id);
    expect(await reader.check("demo:project:read", project("p1", appA.id, { environment: "sandbox" }))).toBe(true);
    expect(await reader.check("demo:project:read", project("p2", appA.id, { environment: "production" }))).toBe(false);

    // The same database through a console with no rule kinds: the Allow with a condition grants nothing.
    const bare = createCorePlatformAuthz(createTestAuth(database()).auth, { modules: [demoModule] });
    const bareReader = asUser(bare, member, org.id);
    expect(await bareReader.check("demo:project:read", project("p1", appA.id, { environment: "sandbox" }))).toBe(false);
  });
});
