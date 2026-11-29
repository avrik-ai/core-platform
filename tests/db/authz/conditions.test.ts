/**
 * The built-in conditions through the platform: the definition lists the three kinds and their fields; each saves with
 * no license and compiles to the Cedar stored before they were built in; a saved condition decides access; a stored
 * condition the definition can't use fails closed (an Allow grants nothing, a Deny applies without it); an unknown
 * kind is refused when saved; and an extension can't add kinds.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { createRole, savePermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { compileRule } from "../../../src/server/authz/compiler.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { defineModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import { definitionView } from "../../../src/server/authz/routes.ts";
import { bundleRequiredAttributes } from "../../../src/server/authz/snapshot.ts";
import { defineExtension } from "../../../src/server/extensions/define-extension.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { testCertificate } from "../../extensions/certificates.ts";
import { createTestAuth } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  demoRule,
  internals,
  project,
  type TestAuthz,
  worlds,
} from "./helpers.ts";

/** The demo module as a later version that no longer allows the environment "sandbox". */
const demoWithoutSandbox = defineModuleAuthorization({
  ...demoModule,
  resourceTypes: {
    ...demoModule.resourceTypes,
    Project: {
      ...demoModule.resourceTypes.Project,
      attributes: {
        environment: {
          label: "Environment",
          description: "Where the project runs.",
          values: [{ value: "production", label: "Production" }],
        },
      },
    },
  },
});

/** The demo module as a later version that stopped declaring Project's attributes and tags. */
const demoWithoutAttributes = defineModuleAuthorization({
  ...demoModule,
  resourceTypes: {
    ...demoModule.resourceTypes,
    Project: { ...demoModule.resourceTypes.Project, attributes: {}, tags: false },
  },
});

/** The demo module with Project's environment required on every check. */
const demoWithRequired = defineModuleAuthorization({
  ...demoModule,
  resourceTypes: {
    ...demoModule.resourceTypes,
    Project: {
      ...demoModule.resourceTypes.Project,
      attributes: {
        environment: { label: "Environment", description: "Where the project runs.", required: true },
      },
    },
  },
});

describe("built-in conditions", () => {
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

  it("lists the three kinds and their fields in the definition", () => {
    const kinds = definitionView(internals(setup.authz)).ruleKinds;
    expect(kinds.map((kind) => kind.kind)).toEqual(["attribute", "tag", "createdByMe"]);
    expect(kinds[0]?.fields).toEqual([
      { name: "name", label: "Attribute", type: "attribute" },
      { name: "values", label: "Values", type: "values" },
    ]);
  });

  it("compile to the same Cedar as before they were built in", () => {
    const definition = internals(setup.authz).definition;
    const text = compileRule(
      definition,
      demoRule({
        conditions: [
          { kind: "attribute", name: "environment", values: ["sandbox"] },
          { kind: "tag", key: "team", values: ["data", "ml"] },
          { kind: "createdByMe" },
        ],
      }),
      { kind: "role", setId: "0191a000-0000-7000-8000-000000000001" },
    );
    expect(text).toContain(
      'when { (resource has environment && resource.environment == "sandbox") && (resource.hasTag("team") && ["data", "ml"].contains(resource.getTag("team"))) && (resource has createdBy && resource.createdBy == principal) }',
    );
  });

  it("refuses a condition kind core-platform doesn't have", async () => {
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

  it("decide by a saved condition with no license, and fail closed when the type no longer fits", async () => {
    const { access, org, appA } = await owner();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const allow = await savePermissionSet(access, {
      kind: "role",
      name: "Read sandbox projects",
      rules: [demoRule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }] })],
      baseVersion: null,
    });
    const deny = await savePermissionSet(access, {
      kind: "role",
      name: "No team ml",
      rules: [
        demoRule({ actions: ["demo:project:read"] }),
        demoRule({ effect: "deny", conditions: [{ kind: "tag", key: "team", values: ["ml"] }] }),
      ],
      baseVersion: null,
    });
    const reader = await createRole(access, { name: "Sandbox reader", scope: "app", permissionSetIds: [allow.id] });
    await assign({ org: org.id, role: reader.id, user: member.id });
    const asMember = asUser(setup.authz, member, org.id);
    expect(await asMember.check("demo:project:read", project("p1", appA.id, { environment: "sandbox" }))).toBe(true);
    expect(await asMember.check("demo:project:read", project("p2", appA.id, { environment: "production" }))).toBe(
      false,
    );

    const other = await make.user();
    await make.orgMember(org.id, other.id);
    const limited = await createRole(access, { name: "Everything but ml", scope: "app", permissionSetIds: [deny.id] });
    await assign({ org: org.id, role: limited.id, user: other.id });
    const asOther = asUser(setup.authz, other, org.id);
    expect(await asOther.check("demo:project:read", { ...project("p3", appA.id), tags: { team: "data" } })).toBe(true);
    expect(await asOther.check("demo:project:read", { ...project("p4", appA.id), tags: { team: "ml" } })).toBe(false);

    // The same database through a console whose demo module no longer declares the attribute or tags: the Allow with
    // a condition grants nothing, and the Deny applies without its condition.
    const later = createCorePlatformAuthz(createTestAuth(database()).auth, { modules: [demoWithoutAttributes] });
    expect(await asUser(later, member, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(
      await asUser(later, other, org.id).check("demo:project:read", {
        ...project("p3", appA.id),
        tags: { team: "data" },
      }),
    ).toBe(false);
  });

  it("fail closed when the module stops allowing a value it still has the attribute for", async () => {
    const { access, org, appA } = await owner();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const set = await savePermissionSet(access, {
      kind: "role",
      name: "Read sandbox projects",
      rules: [demoRule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }] })],
      baseVersion: null,
    });
    const role = await createRole(access, { name: "Sandbox only", scope: "app", permissionSetIds: [set.id] });
    await assign({ org: org.id, role: role.id, user: member.id });
    const sandbox = project("p1", appA.id, { environment: "sandbox" });
    expect(await asUser(setup.authz, member, org.id).check("demo:project:read", sandbox)).toBe(true);
    // The attribute is still declared, so the resource keeps its value; only the rule's own check can refuse it.
    const later = createCorePlatformAuthz(createTestAuth(database()).auth, { modules: [demoWithoutSandbox] });
    expect(await asUser(later, member, org.id).check("demo:project:read", sandbox)).toBe(false);
  });

  it("deny a check that leaves out an attribute its type requires, so a Deny that tests it can't be skipped", async () => {
    const { access, org, appA } = await owner();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const set = await savePermissionSet(access, {
      kind: "role",
      name: "Read all but production",
      rules: [
        demoRule({ actions: ["demo:project:read"] }),
        demoRule({ effect: "deny", conditions: [{ kind: "attribute", name: "environment", values: ["production"] }] }),
      ],
      baseVersion: null,
    });
    const role = await createRole(access, { name: "Not production", scope: "app", permissionSetIds: [set.id] });
    await assign({ org: org.id, role: role.id, user: member.id });
    const production = project("p1", appA.id, { environment: "production" });
    const unstated = project("p1", appA.id);
    // While the attribute is optional, calling code that leaves it out gets past the Deny.
    const asMember = asUser(setup.authz, member, org.id);
    expect(await asMember.check("demo:project:read", production)).toBe(false);
    expect(await asMember.check("demo:project:read", unstated)).toBe(true);

    const strict = createCorePlatformAuthz(createTestAuth(database()).auth, { modules: [demoWithRequired] });
    const asStrict = asUser(strict, member, org.id);
    expect(await asStrict.check("demo:project:read", project("p2", appA.id, { environment: "sandbox" }))).toBe(true);
    expect(await asStrict.check("demo:project:read", production)).toBe(false);
    // Outside production the mistake is thrown, so the calling code is fixed; in production the check is denied.
    await expect(asStrict.check("demo:project:read", unstated)).rejects.toThrow(
      /must pass its "environment" attribute/,
    );
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(await asStrict.check("demo:project:read", unstated)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
    // The console's page gate, a probe with id "*", is asked without attributes and isn't refused for it.
    expect(await asStrict.check("demo:project:read", project("*", appA.id))).toBe(true);
    // Backends get the same rule in the bundle, and nothing new while no module requires an attribute.
    expect(bundleRequiredAttributes(internals(strict).definition)).toEqual({ "demo::Project": ["environment"] });
    expect(bundleRequiredAttributes(internals(setup.authz).definition)).toEqual({});
  });

  it("can't be added by an extension", () => {
    expect(() =>
      defineExtension({
        id: "acme",
        version: "1.0.0",
        certificate: testCertificate({ id: "acme" }),
        ruleKinds: [{ kind: "region" }],
      } as never),
    ).toThrow(/condition kinds are built into core-platform/);
  });
});
