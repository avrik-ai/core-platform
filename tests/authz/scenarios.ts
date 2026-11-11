/**
 * Shared authorization scenarios (004 task T005, research R16). Each one is raw org data (permission sets, roles,
 * assignments, teams) plus requests and expected decisions. The fixtures test compiles them into bundles in
 * go/authz/testdata/fixtures.json, which the TypeScript engine, the Go helper and the Python example all check.
 *
 * Every R16 coverage item must be covered by at least one tagged scenario.
 */
import type { PermissionRule } from "../../src/server/authz/rules.ts";

export const COVERAGE = [
  "compiler:actions-list",
  "compiler:all-actions",
  "compiler:group",
  "compiler:scope-apps",
  "compiler:scope-resources",
  "compiler:attribute",
  "compiler:one-of",
  "compiler:tag",
  "compiler:created-by-me",
  "compiler:everything",
  "system:org-boundary",
  "system:app-limit",
  "guardrail",
  "guardrail-exempt",
  "app-limited-credential",
  "team-role",
  "app-role",
  "removed-team",
  "removed-app",
  "no-roles",
  "inactive-member",
  "other-app-request",
  "module-off",
  "module-not-entitled",
  "module-read-only",
  "module-no-seat",
  "module-over-limit",
] as const;

export type Coverage = (typeof COVERAGE)[number];

export type ScenarioResource = {
  type: "Project" | "Document" | "Org" | "App";
  id?: string;
  /** An App key, such as "a"; omitted for org-level resources. */
  app?: string;
  attributes?: Record<string, string>;
  tags?: Record<string, string>;
  createdBy?: string;
};

export type ScenarioRequest = {
  name: string;
  /** "user:<key>" or "sa:<key>" */
  principal: string;
  credentialApp?: string;
  requestApp?: string;
  action: string;
  resource: ScenarioResource;
  expect: "allow" | "deny" | "not-found";
  /** Determining rules: "<set>#<rule index>" or "system:<key>". */
  by?: string[];
};

export type Scenario = {
  name: string;
  covers: Coverage[];
  sets: Record<
    string,
    { kind?: "role" | "guardrail"; rules: PermissionRule[]; apps?: "all" | string[]; exempt?: string[] }
  >;
  roles: Record<string, string[]>;
  assignments: { role: string; user?: string; team?: string; serviceAccount?: string; app?: string }[];
  teams?: Record<string, string[]>;
  /** App keys in the org. Default ["a", "b"]. */
  apps?: string[];
  disabled?: { users?: string[]; apps?: string[]; teams?: string[]; serviceAccounts?: string[] };
  /** App keys where the demo module is off (feature 005). Every other live App has it on. */
  modulesOff?: string[];
  /**
   * Feature 007: the demo module is a paid module in this bundle, and these are the org's entitlements (module id →
   * ISO expiry, or null). Fixed far-past and far-future dates keep the fixtures deterministic.
   */
  paid?: {
    entitlements: Record<string, string | null>;
    /**
     * Feature 009 (contracts/authz-bundle.md): the bundle's `licensing`, with user keys in `seats` and App keys in
     * `overLimitApps`. Absent: an older producer, so 007's rule applies.
     */
    licensing?: Record<
      string,
      { readOnlyAt: string | null; lockedAt: string | null; seats?: string[]; overLimitApps?: string[] }
    >;
    /** Actions whose `level` the bundle leaves out, which then count as not reading. */
    unlevelled?: string[];
  };
  requests: ScenarioRequest[];
};

const rule = (overrides: Partial<PermissionRule>): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [],
  ...overrides,
});

const project = (app: string, extra: Partial<ScenarioResource> = {}): ScenarioResource => ({
  type: "Project",
  id: `p-${app}`,
  app,
  ...extra,
});

export const SCENARIOS: Scenario[] = [
  {
    name: "editor and guardrail with exemption",
    covers: ["compiler:all-actions", "compiler:attribute", "guardrail", "guardrail-exempt", "compiler:actions-list"],
    sets: {
      editor: { rules: [rule({ actions: "all" })] },
      dba: { rules: [rule({ actions: ["demo:project:read", "demo:project:delete"] })] },
      noProd: {
        kind: "guardrail",
        apps: "all",
        exempt: ["dba"],
        rules: [
          rule({
            effect: "deny",
            actions: ["demo:project:delete"],
            conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
          }),
        ],
      },
    },
    roles: { editor: ["editor"], dba: ["dba"] },
    assignments: [
      { role: "editor", user: "u1" },
      { role: "editor", user: "u2" },
      { role: "dba", user: "u2" },
    ],
    requests: [
      {
        name: "editor deletes a sandbox project",
        principal: "user:u1",
        action: "demo:project:delete",
        resource: project("a", { attributes: { environment: "sandbox" } }),
        expect: "allow",
        by: ["editor#0"],
      },
      {
        name: "editor deletes a production project",
        principal: "user:u1",
        action: "demo:project:delete",
        resource: project("a", { attributes: { environment: "production" } }),
        expect: "deny",
        by: ["noProd#0"],
      },
      {
        name: "exempt role deletes a production project",
        principal: "user:u2",
        action: "demo:project:delete",
        resource: project("a", { attributes: { environment: "production" } }),
        expect: "allow",
      },
      {
        name: "a project without an environment isn't guarded",
        principal: "user:u1",
        action: "demo:project:delete",
        resource: project("b"),
        expect: "allow",
      },
    ],
  },
  {
    name: "app-scoped and team-held roles",
    covers: ["team-role", "app-role", "compiler:scope-apps", "removed-team"],
    sets: {
      reader: { rules: [rule({ actions: ["demo:project:read"] })] },
      bOnly: { rules: [rule({ actions: ["demo:project:update"], scope: { kind: "apps", appIds: ["b"] } })] },
    },
    roles: { reader: ["reader"], bOnly: ["bOnly"] },
    assignments: [
      { role: "reader", team: "analysts", app: "a" },
      { role: "bOnly", user: "u1" },
      { role: "reader", team: "gone" },
    ],
    teams: { analysts: ["u1"], gone: ["u2"] },
    disabled: { teams: ["gone"] },
    requests: [
      {
        name: "team role applies in its App",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "team role doesn't apply in another App",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("b"),
        expect: "deny",
      },
      {
        name: "rule narrowed to App b allows there",
        principal: "user:u1",
        action: "demo:project:update",
        resource: project("b"),
        expect: "allow",
        by: ["bOnly#0"],
      },
      {
        name: "rule narrowed to App b does nothing in App a",
        principal: "user:u1",
        action: "demo:project:update",
        resource: project("a"),
        expect: "deny",
      },
      {
        name: "a removed team grants nothing",
        principal: "user:u2",
        action: "demo:project:read",
        resource: project("a"),
        expect: "deny",
      },
    ],
  },
  {
    name: "conditions",
    covers: ["compiler:tag", "compiler:one-of", "compiler:created-by-me", "compiler:scope-resources", "compiler:group"],
    sets: {
      tagged: {
        rules: [
          rule({
            resourceType: "Document",
            actions: ["demo:document:read"],
            conditions: [{ kind: "tag", key: "team", values: ["data", "ml"] }],
          }),
        ],
      },
      own: {
        rules: [
          rule({ resourceType: "Document", actions: ["demo:document:delete"], conditions: [{ kind: "createdByMe" }] }),
        ],
      },
      envs: {
        rules: [
          rule({
            actions: ["demo:project:update"],
            conditions: [{ kind: "attribute", name: "environment", values: ["sandbox", "production"] }],
          }),
        ],
      },
      one: { rules: [rule({ actions: ["demo:read-all"], scope: { kind: "resources", resourceIds: ["p-chosen"] } })] },
    },
    roles: { tagged: ["tagged"], own: ["own"], envs: ["envs"], one: ["one"] },
    assignments: [
      { role: "tagged", user: "u1" },
      { role: "own", user: "u1" },
      { role: "envs", user: "u1" },
      { role: "one", user: "u2" },
    ],
    requests: [
      {
        name: "tag is one of",
        principal: "user:u1",
        action: "demo:document:read",
        resource: { type: "Document", id: "d1", app: "a", tags: { team: "ml" } },
        expect: "allow",
      },
      {
        name: "tag differs",
        principal: "user:u1",
        action: "demo:document:read",
        resource: { type: "Document", id: "d2", app: "a", tags: { team: "ops" } },
        expect: "deny",
      },
      {
        name: "no tag",
        principal: "user:u1",
        action: "demo:document:read",
        resource: { type: "Document", id: "d3", app: "a" },
        expect: "deny",
      },
      {
        name: "created by me",
        principal: "user:u1",
        action: "demo:document:delete",
        resource: { type: "Document", id: "d4", app: "a", createdBy: "u1" },
        expect: "allow",
      },
      {
        name: "created by someone else",
        principal: "user:u1",
        action: "demo:document:delete",
        resource: { type: "Document", id: "d5", app: "a", createdBy: "u2" },
        expect: "deny",
      },
      {
        name: "attribute is one of",
        principal: "user:u1",
        action: "demo:project:update",
        resource: project("a", { attributes: { environment: "production" } }),
        expect: "allow",
      },
      {
        name: "chosen resource through a group",
        principal: "user:u2",
        action: "demo:project:read",
        resource: { type: "Project", id: "p-chosen", app: "b" },
        expect: "allow",
      },
      {
        name: "another resource",
        principal: "user:u2",
        action: "demo:project:read",
        resource: { type: "Project", id: "p-other", app: "b" },
        expect: "deny",
      },
    ],
  },
  {
    name: "credentials, locations and membership",
    covers: [
      "app-limited-credential",
      "system:app-limit",
      "system:org-boundary",
      "removed-app",
      "no-roles",
      "inactive-member",
      "other-app-request",
      "compiler:everything",
    ],
    sets: {
      owner: { rules: [rule({ module: "*", resourceType: "*", actions: "all", except: ["platform:org:delete"] })] },
      reader: { rules: [rule({ actions: ["demo:project:read"] })] },
    },
    roles: { owner: ["owner"], reader: ["reader"] },
    assignments: [
      { role: "owner", user: "u1" },
      { role: "reader", serviceAccount: "s1" },
      { role: "reader", user: "u3", app: "gone" },
      { role: "reader", user: "u4" },
    ],
    apps: ["a", "b", "gone"],
    disabled: { apps: ["gone"], users: ["u4"] },
    requests: [
      {
        name: "everything rule allows platform actions",
        principal: "user:u1",
        action: "platform:settings:manage",
        resource: { type: "Org" },
        expect: "allow",
      },
      {
        name: "everything rule leaves excluded actions out",
        principal: "user:u1",
        action: "platform:org:delete",
        resource: { type: "Org" },
        expect: "deny",
      },
      {
        name: "App-limited key inside its App",
        principal: "sa:s1",
        credentialApp: "a",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "App-limited key outside its App",
        principal: "sa:s1",
        credentialApp: "a",
        action: "demo:project:read",
        resource: project("b"),
        expect: "not-found",
      },
      {
        name: "App-limited key on an org-level resource",
        principal: "user:u1",
        credentialApp: "a",
        action: "platform:settings:manage",
        resource: { type: "Org" },
        expect: "not-found",
      },
      {
        name: "App-limited key on its own App",
        principal: "user:u1",
        credentialApp: "a",
        action: "platform:app:manage",
        resource: { type: "App", id: "a", app: "a" },
        expect: "allow",
      },
      {
        name: "a resource in another org's App",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("elsewhere"),
        expect: "not-found",
      },
      {
        name: "a resource in a removed App",
        principal: "user:u3",
        action: "demo:project:read",
        resource: project("gone"),
        expect: "not-found",
      },
      {
        name: "a resource in another App than the request's",
        principal: "user:u1",
        requestApp: "a",
        action: "demo:project:read",
        resource: project("b"),
        expect: "not-found",
      },
      {
        name: "a principal with no roles",
        principal: "user:u9",
        action: "demo:project:read",
        resource: project("a"),
        expect: "deny",
      },
      {
        name: "a suspended member",
        principal: "user:u4",
        action: "demo:project:read",
        resource: project("a"),
        expect: "deny",
      },
    ],
  },
  {
    name: "modules in Apps",
    covers: ["module-off"],
    sets: {
      reader: { rules: [rule({ actions: ["demo:project:read"] })] },
      admin: { rules: [rule({ module: "platform", resourceType: "App", actions: ["platform:app:read"] })] },
    },
    roles: { reader: ["reader"], admin: ["admin"] },
    assignments: [
      { role: "reader", user: "u1" },
      { role: "admin", user: "u1" },
    ],
    modulesOff: ["b"],
    requests: [
      {
        name: "a module's action where it's on",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "a module's action where it's off",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("b"),
        expect: "not-found",
      },
      {
        name: "platform actions aren't gated by modules",
        principal: "user:u1",
        action: "platform:app:read",
        resource: { type: "App", id: "b", app: "b" },
        expect: "allow",
      },
    ],
  },
  ...(
    [
      ["with no entitlement", {}, "not-found"],
      ["with an expired entitlement", { demo: "2000-01-01T00:00:00.000Z" }, "not-found"],
      ["with an unexpired entitlement", { demo: "2999-01-01T00:00:00.000Z" }, "allow"],
      ["with an entitlement that never expires", { demo: null }, "allow"],
    ] as const
  ).map(
    ([label, entitlements, expected]): Scenario => ({
      name: `a paid module ${label}`,
      covers: ["module-not-entitled"],
      sets: {
        reader: { rules: [rule({ actions: ["demo:project:read"] })] },
        admin: { rules: [rule({ module: "platform", resourceType: "App", actions: ["platform:app:read"] })] },
      },
      roles: { reader: ["reader"], admin: ["admin"] },
      assignments: [
        { role: "reader", user: "u1" },
        { role: "admin", user: "u1" },
      ],
      paid: { entitlements },
      requests: [
        {
          name: "the paid module's action",
          principal: "user:u1",
          action: "demo:project:read",
          resource: project("a"),
          expect: expected,
        },
        {
          name: "a platform action is never gated by entitlement",
          principal: "user:u1",
          action: "platform:app:read",
          resource: { type: "App", app: "a" },
          expect: "allow",
        },
      ],
    }),
  ),
  {
    name: "service accounts and the audit log per App (feature 008)",
    covers: ["app-role"],
    sets: {
      appAdmin: {
        rules: [
          rule({ module: "platform", resourceType: "App", actions: ["platform:apikey:manage", "platform:audit:read"] }),
        ],
      },
      auditor: { rules: [rule({ module: "platform", resourceType: "Org", actions: ["platform:audit:read"] })] },
    },
    roles: { appAdmin: ["appAdmin"], auditor: ["auditor"] },
    assignments: [
      { role: "appAdmin", user: "u1", app: "a" },
      { role: "auditor", user: "u2" },
    ],
    requests: [
      {
        name: "an App-level manager manages keys in its App",
        principal: "user:u1",
        action: "platform:apikey:manage",
        resource: { type: "App", id: "a", app: "a" },
        expect: "allow",
      },
      {
        name: "an App-level manager doesn't manage another App's keys",
        principal: "user:u1",
        action: "platform:apikey:manage",
        resource: { type: "App", id: "b", app: "b" },
        expect: "deny",
      },
      {
        name: "an App-level manager doesn't manage org service accounts",
        principal: "user:u1",
        action: "platform:apikey:manage",
        resource: { type: "Org" },
        expect: "deny",
      },
      {
        name: "an App-level reader reads its App's audit records",
        principal: "user:u1",
        action: "platform:audit:read",
        resource: { type: "App", id: "a", app: "a" },
        expect: "allow",
      },
      {
        name: "an App-level reader doesn't read the whole org's",
        principal: "user:u1",
        action: "platform:audit:read",
        resource: { type: "Org" },
        expect: "deny",
      },
      {
        name: "an org-wide auditor reads the whole org's",
        principal: "user:u2",
        action: "platform:audit:read",
        resource: { type: "Org" },
        expect: "allow",
      },
    ],
  },
  {
    name: "a paid module in its read-only stage",
    covers: ["module-read-only"],
    sets: { editor: { rules: [rule({ actions: "all" }), rule({ resourceType: "Document", actions: "all" })] } },
    roles: { editor: ["editor"] },
    assignments: [{ role: "editor", user: "u1" }],
    paid: {
      entitlements: { demo: "2000-01-01T00:00:00.000Z" },
      licensing: { demo: { readOnlyAt: "2000-01-01T00:00:00.000Z", lockedAt: "2999-01-01T00:00:00.000Z" } },
      unlevelled: ["demo:document:read"],
    },
    requests: [
      {
        name: "a reading action is allowed",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "a write action is refused",
        principal: "user:u1",
        action: "demo:project:update",
        resource: project("a"),
        expect: "not-found",
      },
      {
        name: "an admin action is refused",
        principal: "user:u1",
        action: "demo:project:delete",
        resource: project("a"),
        expect: "not-found",
      },
      {
        name: "an action with no level counts as a write",
        principal: "user:u1",
        action: "demo:document:read",
        resource: { type: "Document", id: "d-a", app: "a" },
        expect: "not-found",
      },
    ],
  },
  {
    name: "a paid module past its read-only period",
    covers: ["module-not-entitled"],
    sets: {
      editor: { rules: [rule({ actions: "all" })] },
      admin: { rules: [rule({ module: "platform", resourceType: "App", actions: ["platform:app:read"] })] },
    },
    roles: { editor: ["editor"], admin: ["admin"] },
    assignments: [
      { role: "editor", user: "u1" },
      { role: "admin", user: "u1" },
    ],
    paid: {
      entitlements: { demo: "2000-01-01T00:00:00.000Z" },
      licensing: { demo: { readOnlyAt: "2000-01-01T00:00:00.000Z", lockedAt: "2000-01-01T00:00:00.000Z" } },
    },
    requests: [
      {
        name: "even reading is refused once locked",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "not-found",
      },
      {
        name: "platform actions are never gated",
        principal: "user:u1",
        action: "platform:app:read",
        resource: { type: "App", app: "a" },
        expect: "allow",
      },
    ],
  },
  {
    name: "a paid module with a seat limit",
    covers: ["module-no-seat"],
    sets: { reader: { rules: [rule({ actions: ["demo:project:read"] })] } },
    roles: { reader: ["reader"] },
    assignments: [
      { role: "reader", user: "u1" },
      { role: "reader", user: "u2" },
      { role: "reader", serviceAccount: "s1" },
    ],
    paid: { entitlements: { demo: null }, licensing: { demo: { readOnlyAt: null, lockedAt: null, seats: ["u1"] } } },
    requests: [
      {
        name: "a user with a seat is allowed",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "a user without a seat is refused",
        principal: "user:u2",
        action: "demo:project:read",
        resource: project("a"),
        expect: "not-found",
      },
      {
        name: "a service account needs no seat",
        principal: "sa:s1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
    ],
  },
  {
    name: "a paid module over a lowered App limit",
    covers: ["module-over-limit"],
    sets: { reader: { rules: [rule({ actions: ["demo:project:read"] })] } },
    roles: { reader: ["reader"] },
    assignments: [{ role: "reader", user: "u1" }],
    paid: {
      entitlements: { demo: null },
      licensing: { demo: { readOnlyAt: null, lockedAt: null, overLimitApps: ["b"] } },
    },
    requests: [
      {
        name: "the App within the limit is allowed",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("a"),
        expect: "allow",
      },
      {
        name: "the App over the limit is refused",
        principal: "user:u1",
        action: "demo:project:read",
        resource: project("b"),
        expect: "not-found",
      },
    ],
  },
];
