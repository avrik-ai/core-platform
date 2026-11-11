// @vitest-environment node
/**
 * Module declarations (004 task T038, FR-003, FR-018, FR-019): clashes and invalid declarations stop the console, and
 * a group rule covers actions added to the group later.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { compileRule } from "../../../src/server/authz/compiler.ts";
import { defineModuleAuthorization, type ModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import { decide, loadCedar } from "../../../src/server/authz/engine.ts";
import { loadRequest } from "../../../src/server/authz/loader.ts";
import { AuthzDeclarationError, buildDefinition } from "../../../src/server/authz/schema.ts";
import { bundleActions, indexBundle } from "../../../src/server/authz/snapshot.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";

const base = (overrides: Partial<ModuleAuthorization> = {}): ModuleAuthorization =>
  defineModuleAuthorization({
    id: "other",
    version: "1.0.0",
    label: "Other",
    resourceTypes: { Thing: { label: "Thing", description: "A thing." } },
    actions: {
      "other:thing:read": { label: "View things", description: "View.", resourceType: "Thing", level: "read" },
    },
    ...overrides,
  });

function refusal(modules: ModuleAuthorization[]): string {
  try {
    buildDefinition(modules);
  } catch (error) {
    expect(error).toBeInstanceOf(AuthzDeclarationError);
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("module declarations", () => {
  beforeAll(async () => {
    await loadCedar();
  });

  it("accepts the sample module and builds its groups and built-in levels", () => {
    const definition = buildDefinition([demoModule, base()]);
    expect(definition.groups.has("demo:project:*")).toBe(true);
    expect(definition.groups.has("demo:*")).toBe(true);
    expect(definition.actions.get("demo:project:read")?.parents).toEqual(["demo:project:*", "demo:read-all"]);
  });

  it("refuses two modules with one id, naming the module", () => {
    expect(refusal([base(), base()])).toContain('module "other": two modules have this id');
    expect(refusal([base({ id: "platform" })])).toContain('module "platform"');
  });

  it("refuses an action or group declared twice", () => {
    expect(
      refusal([
        base(),
        base({
          id: "else",
          actions: { "other:thing:read": { label: "x", description: "x", resourceType: "Thing", level: "read" } },
        }),
      ]),
    ).toContain('must be named "else:<type>:<verb>"');
    expect(
      refusal([
        base({
          groups: {
            "other:thing:*": {
              label: "Clash",
              description: "Clashes with the type group.",
              actions: ["other:thing:read"],
            },
          },
        }),
      ]),
    ).toContain('group "other:thing:*" is declared twice');
  });

  it("refuses an action whose resource type isn't declared, and a built-in role naming an unknown action", () => {
    expect(
      refusal([
        base({
          actions: { "other:widget:read": { label: "x", description: "x", resourceType: "Widget", level: "read" } },
        }),
      ]),
    ).toContain('names resource type "Widget", which isn\'t declared');
    expect(
      refusal([
        base({ builtInRoles: { auditor: { label: "Other Auditor", description: "x", actions: ["other:thing:fly"] } } }),
      ]),
    ).toContain('built-in role "auditor" names action "other:thing:fly"');
  });

  it("refuses an invalid module id or version", () => {
    expect(refusal([base({ id: "Not_Valid" })])).toContain("lowercase letters, digits and hyphens");
    expect(refusal([base({ version: "one" })])).toContain("isn't a semantic version");
  });

  it("lets a group rule cover actions added to the group later, without a new version", () => {
    const v1 = buildDefinition([demoModule]);
    const policy = compileRule(
      v1,
      {
        effect: "allow",
        module: "demo",
        resourceType: "Project",
        actions: ["demo:read-all"],
        scope: { kind: "assigned" },
        conditions: [],
      },
      { kind: "role", setId: "set" },
    );
    // Version 2 of the module adds an action to the group. The stored policy text is unchanged.
    const v2 = buildDefinition([
      {
        ...demoModule,
        version: "1.1.0",
        actions: {
          ...demoModule.actions,
          "demo:project:export": {
            label: "Export projects",
            description: "Export.",
            resourceType: "Project",
            level: "read",
          },
        },
        groups: {
          "demo:read-all": {
            label: "Read everything",
            description: "x",
            actions: ["demo:project:read", "demo:document:read", "demo:project:export"],
          },
        },
      },
    ]);
    const snapshot = indexBundle({
      format: 1,
      org: "org",
      version: "1.1",
      policies: { p: policy },
      system: [],
      guardrails: [],
      permissionSets: { set: ["p"] },
      roles: { role: ["set"] },
      assignments: [{ id: "a", role: "role", user: "u", app: null }],
      teams: {},
      apps: ["app"],
      appModules: {},
      disabled: { users: [], apps: [], teams: [], serviceAccounts: [] },
      actions: bundleActions(v2),
      labels: { policies: {}, roles: {}, permissionSets: {}, teams: {}, apps: {} },
    });
    const loaded = loadRequest(snapshot, {
      principal: { type: "user", id: "u" },
      credentialAppId: null,
      requestAppId: null,
      action: "demo:project:export",
      resource: { cedarType: "demo::Project", id: "p1", appId: "app", attributes: {}, tags: {}, createdBy: null },
    });
    expect(decide(loaded.sliceKey, loaded.policies, loaded.request).allowed).toBe(true);
  });
});
