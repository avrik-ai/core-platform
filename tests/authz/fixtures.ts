/**
 * Turns the shared scenarios into bundles and requests with deterministic ids (004 tasks T005 and T012), and decides
 * them with the TypeScript engine. The same bundles go to go/authz/testdata/fixtures.json.
 */
import { v5 } from "uuid";

import { SYSTEM_POLICY_IDS } from "../../src/server/authz/builtins.ts";
import { compileRule, SYSTEM_POLICY_TEXT, type SystemPolicyKey } from "../../src/server/authz/compiler.ts";
import { decide } from "../../src/server/authz/engine.ts";
import { type LoadInput, loadRequest, locationProblem, moduleProblem } from "../../src/server/authz/loader.ts";
import type { AuthzDefinition } from "../../src/server/authz/schema.ts";
import { type AuthzBundle, bundleActions, indexBundle, type OrgSnapshot } from "../../src/server/authz/snapshot.ts";
import type { Scenario, ScenarioRequest } from "./scenarios.ts";

const NAMESPACE = "8e2b1f6a-3c4d-5e6f-8a9b-0c1d2e3f4a5b";

export function scenarioIds(scenario: Scenario) {
  const id = (kind: string, key: string) => v5(`${scenario.name}:${kind}:${key}`, NAMESPACE);
  return {
    org: id("org", "org"),
    app: (key: string) => id("app", key),
    user: (key: string) => id("user", key),
    team: (key: string) => id("team", key),
    serviceAccount: (key: string) => id("sa", key),
    role: (key: string) => id("role", key),
    set: (key: string) => id("set", key),
    policy: (set: string, index: number) => id("policy", `${set}#${index}`),
    assignment: (index: number) => id("assignment", String(index)),
  };
}

export function scenarioBundle(definition: AuthzDefinition, scenario: Scenario): AuthzBundle {
  const ids = scenarioIds(scenario);
  const apps = scenario.apps ?? ["a", "b"];
  const bundle: AuthzBundle = {
    format: 1,
    org: ids.org,
    version: "1.1",
    policies: {},
    system: [],
    guardrails: [],
    permissionSets: {},
    roles: {},
    assignments: [],
    teams: {},
    apps: apps.map(ids.app).sort(),
    appModules: Object.fromEntries(
      apps
        .filter((key) => !(scenario.disabled?.apps ?? []).includes(key))
        .map((key) => [ids.app(key), (scenario.modulesOff ?? []).includes(key) ? [] : ["demo"]] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    ...(scenario.paid ? { paidModules: ["demo"], entitlements: scenario.paid.entitlements } : {}),
    ...(scenario.paid?.licensing
      ? {
          licensing: Object.fromEntries(
            Object.entries(scenario.paid.licensing).map(([module, terms]) => [
              module,
              {
                readOnlyAt: terms.readOnlyAt,
                lockedAt: terms.lockedAt,
                ...(terms.seats ? { seats: terms.seats.map(ids.user).sort() } : {}),
                ...(terms.overLimitApps ? { overLimitApps: terms.overLimitApps.map(ids.app).sort() } : {}),
              },
            ]),
          ),
        }
      : {}),
    disabled: {
      users: (scenario.disabled?.users ?? []).map(ids.user).sort(),
      apps: (scenario.disabled?.apps ?? []).map(ids.app).sort(),
      teams: (scenario.disabled?.teams ?? []).map(ids.team).sort(),
      serviceAccounts: (scenario.disabled?.serviceAccounts ?? []).map(ids.serviceAccount).sort(),
    },
    actions: bundleActions(definition).map((action) =>
      scenario.paid?.unlevelled?.includes(action.id) ? { id: action.id, parents: action.parents } : action,
    ),
    labels: { policies: {}, roles: {}, permissionSets: {}, teams: {}, apps: {} },
  };
  for (const [key, text] of Object.entries(SYSTEM_POLICY_TEXT) as [SystemPolicyKey, string][]) {
    bundle.policies[SYSTEM_POLICY_IDS[key]] = text;
    bundle.system.push(SYSTEM_POLICY_IDS[key]);
    bundle.labels.policies[SYSTEM_POLICY_IDS[key]] = { kind: "system", rule: key };
  }
  bundle.system.sort();
  for (const [key, set] of Object.entries(scenario.sets)) {
    const setId = ids.set(key);
    const kind = set.kind ?? "role";
    bundle.labels.permissionSets[setId] = key;
    if (kind === "role") bundle.permissionSets[setId] = [];
    set.rules.forEach((original, index) => {
      // Scenarios name Apps by key; rules hold real ids.
      const rule =
        original.scope.kind === "apps"
          ? { ...original, scope: { kind: "apps" as const, appIds: original.scope.appIds.map(ids.app) } }
          : original;
      const policyId = ids.policy(key, index);
      const text =
        kind === "role"
          ? compileRule(definition, rule, { kind: "role", setId })
          : compileRule(definition, rule, {
              kind: "guardrail",
              setId,
              orgId: ids.org,
              guardrail: {
                apps: set.apps === "all" || !set.apps ? "all" : set.apps.map(ids.app),
                exemptRoleIds: (set.exempt ?? []).map(ids.role),
              },
            });
      bundle.policies[policyId] = text;
      bundle.labels.policies[policyId] = {
        kind: kind === "role" ? "rule" : "guardrail",
        permissionSetId: setId,
        permissionSet: key,
        ruleIndex: index,
        rule: `${key}#${index}`,
      };
      if (kind === "role") bundle.permissionSets[setId]?.push(policyId);
      else
        bundle.guardrails.push({
          policy: policyId,
          set: setId,
          apps: set.apps === "all" || !set.apps ? "all" : set.apps.map(ids.app),
        });
    });
  }
  for (const [key, sets] of Object.entries(scenario.roles)) {
    bundle.roles[ids.role(key)] = sets.map(ids.set);
    bundle.labels.roles[ids.role(key)] = key;
  }
  scenario.assignments.forEach((assignment, index) => {
    bundle.assignments.push({
      id: ids.assignment(index),
      role: ids.role(assignment.role),
      ...(assignment.user ? { user: ids.user(assignment.user) } : {}),
      ...(assignment.team ? { team: ids.team(assignment.team) } : {}),
      ...(assignment.serviceAccount ? { serviceAccount: ids.serviceAccount(assignment.serviceAccount) } : {}),
      app: assignment.app ? ids.app(assignment.app) : null,
    });
  });
  for (const [key, members] of Object.entries(scenario.teams ?? {})) {
    bundle.teams[ids.team(key)] = members.map(ids.user);
    bundle.labels.teams[ids.team(key)] = key;
  }
  for (const key of apps) bundle.labels.apps[ids.app(key)] = key;
  return bundle;
}

const CEDAR_TYPES: Record<string, string> = {
  Project: "demo::Project",
  Document: "demo::Document",
  Org: "platform::Org",
  App: "platform::App",
};

export function requestInput(scenario: Scenario, request: ScenarioRequest): LoadInput {
  const ids = scenarioIds(scenario);
  const [kind, key] = request.principal.split(":") as [string, string];
  const r = request.resource;
  const appId = r.app ? ids.app(r.app) : null;
  const cedarType = CEDAR_TYPES[r.type] as string;
  return {
    principal:
      kind === "sa" ? { type: "service_account", id: ids.serviceAccount(key) } : { type: "user", id: ids.user(key) },
    credentialAppId: request.credentialApp ? ids.app(request.credentialApp) : null,
    requestAppId: request.requestApp ? ids.app(request.requestApp) : null,
    action: request.action,
    resource: {
      cedarType,
      id: r.type === "Org" ? ids.org : r.type === "App" ? (appId as string) : (r.id as string),
      appId,
      attributes: r.attributes ?? {},
      tags: r.tags ?? {},
      createdBy: r.createdBy ? ids.user(r.createdBy) : null,
    },
  };
}

/** `reason` is the gate's reason for a not-found decision, which every runtime records in its audit (feature 009). */
export type Outcome = { decision: "allow" | "deny" | "not-found"; policies: string[]; reason?: string };

export function decideWith(snapshot: OrgSnapshot, input: LoadInput): Outcome {
  const problem =
    locationProblem(snapshot, input) ?? moduleProblem(snapshot, input.action, input.resource.appId, input.principal);
  if (problem) return { decision: "not-found", policies: [], reason: problem };
  const loaded = loadRequest(snapshot, input);
  const result = decide(loaded.sliceKey, loaded.policies, loaded.request);
  return { decision: result.allowed && result.errors.length === 0 ? "allow" : "deny", policies: result.policies };
}

/** The fixtures file's content: every scenario's bundle, requests and the TypeScript engine's outcomes. */
export function buildFixtures(definition: AuthzDefinition, scenarios: Scenario[]) {
  return {
    format: 1,
    note: "Generated by tests/db/authz/fixtures.test.ts from tests/authz/scenarios.ts. Regenerate with UPDATE_AUTHZ_FIXTURES=1.",
    scenarios: scenarios.map((scenario) => {
      const bundle = scenarioBundle(definition, scenario);
      const snapshot = indexBundle(bundle);
      return {
        name: scenario.name,
        bundle,
        requests: scenario.requests.map((request) => {
          const input = requestInput(scenario, request);
          const outcome = decideWith(snapshot, input);
          return {
            name: request.name,
            principal: input.principal,
            credentialApp: input.credentialAppId ?? "",
            requestApp: input.requestAppId ?? "",
            action: input.action,
            resource: {
              type: input.resource.cedarType,
              id: input.resource.id,
              app: input.resource.appId ?? "",
              attributes: input.resource.attributes,
              tags: input.resource.tags,
              createdBy: input.resource.createdBy ?? "",
            },
            decision: outcome.decision,
            policies: outcome.policies,
            reason: outcome.reason ?? "",
          };
        }),
      };
    }),
  };
}
