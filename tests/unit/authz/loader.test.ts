// @vitest-environment node
/**
 * The entity loader (004 task T011, data-model.md "Entity model"): which roles apply where, the entities and context,
 * and the policy slice.
 */
import { describe, expect, it } from "vitest";

import {
  holdingsFor,
  type LoadInput,
  loadRequest,
  locationProblem,
  moduleProblem,
} from "../../../src/server/authz/loader.ts";
import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { indexBundle } from "../../../src/server/authz/snapshot.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { scenarioBundle, scenarioIds } from "../../authz/fixtures.ts";
import type { Scenario } from "../../authz/scenarios.ts";

const definition = buildDefinition([demoModule]);
const read: PermissionRule = {
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [],
};

const scenario: Scenario = {
  name: "loader",
  covers: [],
  sets: {
    reader: { rules: [read] },
    other: { rules: [{ ...read, actions: ["demo:project:update"] }] },
    guardA: { kind: "guardrail", apps: ["a"], rules: [{ ...read, effect: "deny", actions: ["demo:project:delete"] }] },
    complianceAll: {
      kind: "guardrail",
      apps: "all",
      rules: [{ ...read, effect: "deny", actions: ["demo:project:delete"] }],
    },
  },
  roles: { orgWide: ["reader"], inA: ["reader"], viaTeam: ["other"], unused: ["other"] },
  assignments: [
    { role: "orgWide", user: "u1" },
    { role: "inA", user: "u2", app: "a" },
    { role: "viaTeam", team: "t1" },
    { role: "viaTeam", team: "removed" },
    { role: "orgWide", serviceAccount: "disabled" },
    { role: "orgWide", user: "suspended" },
    { role: "inA", user: "u5", app: "gone" },
  ],
  teams: { t1: ["u2"], removed: ["u3"] },
  apps: ["a", "b", "gone"],
  disabled: { teams: ["removed"], serviceAccounts: ["disabled"], users: ["suspended"], apps: ["gone"] },
  requests: [],
};

const ids = scenarioIds(scenario);
const snapshot = indexBundle(scenarioBundle(definition, scenario));
const at = (app: string | null) => ({
  cedarType: app ? "demo::Project" : "platform::Org",
  id: app ? "p1" : ids.org,
  appId: app ? ids.app(app) : null,
  attributes: {},
  tags: {},
  createdBy: null,
});
const input = (principal: LoadInput["principal"], app: string | null, extra: Partial<LoadInput> = {}): LoadInput => ({
  principal,
  credentialAppId: null,
  requestAppId: null,
  action: app ? "demo:project:read" : "platform:settings:manage",
  resource: at(app),
  ...extra,
});
const user = (key: string) => ({ type: "user" as const, id: ids.user(key) });
const roleIds = (principal: LoadInput["principal"], app: string | null) =>
  holdingsFor(snapshot, principal, app ? ids.app(app) : null)
    .holdings.map((h) => h.roleId)
    .sort();

describe("entity loader", () => {
  it("applies whole-org roles everywhere and App roles only in their App", () => {
    expect(roleIds(user("u1"), "a")).toEqual([ids.role("orgWide")]);
    expect(roleIds(user("u1"), "b")).toEqual([ids.role("orgWide")]);
    expect(roleIds(user("u2"), "a")).toEqual([ids.role("inA"), ids.role("viaTeam")].sort());
    expect(roleIds(user("u2"), "b")).toEqual([ids.role("viaTeam")]);
  });

  it("applies only whole-org roles to org-level resources", () => {
    expect(roleIds(user("u2"), null)).toEqual([ids.role("viaTeam")]);
  });

  it("gives team-held roles to the team's members, and nothing through removed teams", () => {
    const loaded = loadRequest(snapshot, input(user("u2"), "a"));
    const principal = loaded.request.entities[0];
    expect(principal?.parents).toContainEqual({ type: "platform::Team", id: ids.team("t1") });
    const team = loaded.request.entities.find((entity) => entity.uid.id === ids.team("t1"));
    expect(team?.parents).toEqual([{ type: "platform::Role", id: ids.role("viaTeam") }]);
    expect(roleIds(user("u3"), "a")).toEqual([]);
  });

  it("gives disabled service accounts, inactive members and removed-App assignments nothing", () => {
    expect(roleIds({ type: "service_account", id: ids.serviceAccount("disabled") }, "a")).toEqual([]);
    expect(roleIds(user("suspended"), "a")).toEqual([]);
    expect(roleIds(user("u5"), "gone")).toEqual([]);
  });

  it("refuses a module's actions in an App where the module is off, and only those (feature 005)", () => {
    const off = indexBundle(scenarioBundle(definition, { ...scenario, modulesOff: ["b"] }));
    expect(moduleProblem(off, "demo:project:read", ids.app("a"), null)).toBeNull();
    expect(moduleProblem(off, "demo:project:read", ids.app("b"), null)).toBe("module-off");
    expect(moduleProblem(off, "demo:project:read", null, null)).toBeNull();
    expect(moduleProblem(off, "platform:app:read", ids.app("b"), null)).toBeNull();
    expect(moduleProblem(off, "paid:report:read", ids.app("a"), null)).toBe("module-off");
  });

  it("applies the license gate's steps in order (feature 009, contracts/authz-bundle.md)", () => {
    const PAST = "2000-01-01T00:00:00.000Z";
    const FUTURE = "2999-01-01T00:00:00.000Z";
    const u1 = { type: "user" as const, id: ids.user("u1") };
    const sa = { type: "service_account" as const, id: ids.serviceAccount("s1") };
    const gate = (
      paid: Scenario["paid"],
      action = "demo:project:read",
      principal: { type: "user" | "service_account"; id: string } | null = u1,
      app = "a",
      level?: string,
    ) =>
      moduleProblem(
        indexBundle(scenarioBundle(definition, { ...scenario, paid })),
        action,
        ids.app(app),
        principal,
        level,
      );
    // 1. Not entitled, or locked: even reading, and before every other step.
    expect(gate({ entitlements: {} })).toBe("module-not-entitled");
    const locked = {
      entitlements: { demo: PAST },
      licensing: { demo: { readOnlyAt: PAST, lockedAt: PAST, seats: [] } },
    };
    expect(gate(locked)).toBe("module-not-entitled");
    // 2. Without licensing, 007's rule on the expiry.
    expect(gate({ entitlements: { demo: PAST } })).toBe("module-not-entitled");
    expect(gate({ entitlements: { demo: FUTURE } })).toBeNull();
    // 3. Read-only: reading allowed, anything else refused, and a missing level counts as not reading.
    const readOnly = {
      entitlements: { demo: PAST },
      licensing: { demo: { readOnlyAt: PAST, lockedAt: FUTURE, seats: [] } },
    };
    expect(gate({ ...readOnly, licensing: { demo: { readOnlyAt: PAST, lockedAt: FUTURE } } })).toBeNull();
    expect(gate(readOnly, "demo:project:update")).toBe("module-read-only");
    expect(gate({ ...readOnly, unlevelled: ["demo:project:read"] })).toBe("module-read-only");
    expect(gate(readOnly, "demo:project:read", u1, "a", "read")).toBe("module-no-seat");
    // 4. Seats matter only for users.
    const seats = {
      entitlements: { demo: null },
      licensing: { demo: { readOnlyAt: null, lockedAt: null, seats: ["u2"], overLimitApps: ["b"] } },
    };
    expect(gate(seats)).toBe("module-no-seat");
    expect(gate(seats, "demo:project:read", sa)).toBeNull();
    expect(gate(seats, "demo:project:read", sa, "b")).toBe("module-over-limit");
    // 5. Over the App limit, then 005's enablement.
    expect(gate(seats, "demo:project:read", sa, "b")).toBe("module-over-limit");
    // Platform actions are never gated.
    expect(gate(locked, "platform:app:read")).toBeNull();
  });

  it("refuses resources outside the org, a removed App, another App than the request's or the credential's", () => {
    expect(
      locationProblem(snapshot, { ...input(user("u1"), "a"), resource: { ...at("a"), appId: "not-an-app" } }),
    ).toBe("app-not-in-org");
    expect(locationProblem(snapshot, input(user("u1"), "gone"))).toBe("app-not-in-org");
    expect(locationProblem(snapshot, input(user("u1"), "b", { requestAppId: ids.app("a") }))).toBe("other-app");
    expect(locationProblem(snapshot, input(user("u1"), "b", { credentialAppId: ids.app("a") }))).toBe(
      "outside-credential-app",
    );
    expect(locationProblem(snapshot, input(user("u1"), null, { credentialAppId: ids.app("a") }))).toBe(
      "outside-credential-app",
    );
    expect(locationProblem(snapshot, input(user("u1"), null, { requestAppId: ids.app("a") }))).toBeNull();
  });

  it("puts the org and credential App in the context", () => {
    const loaded = loadRequest(snapshot, input(user("u1"), "a", { credentialAppId: ids.app("a") }));
    expect(loaded.request.context).toEqual({
      org: { __entity: { type: "platform::Org", id: ids.org } },
      credentialApp: { __entity: { type: "platform::App", id: ids.app("a") } },
    });
  });

  it("slices to system policies, covering guardrails and reachable sets only", () => {
    const inA = Object.keys(loadRequest(snapshot, input(user("u1"), "a")).policies);
    expect(inA).toContain(ids.policy("reader", 0));
    expect(inA).not.toContain(ids.policy("other", 0));
    expect(inA).toContain(ids.policy("guardA", 0));
    expect(inA).toContain(ids.policy("complianceAll", 0));
    expect(inA).toEqual(expect.arrayContaining(snapshot.bundle.system));
    const inB = Object.keys(loadRequest(snapshot, input(user("u1"), "b")).policies);
    expect(inB).not.toContain(ids.policy("guardA", 0));
    expect(inB).toContain(ids.policy("complianceAll", 0));
    const noGuardrails = Object.keys(
      loadRequest(snapshot, input(user("u1"), "a"), { includeGuardrails: false }).policies,
    );
    expect(noGuardrails).not.toContain(ids.policy("complianceAll", 0));
    expect(loadRequest(snapshot, input(user("u1"), "a")).sliceKey).toBe(
      loadRequest(snapshot, input(user("u1"), "a")).sliceKey,
    );
  });
});
