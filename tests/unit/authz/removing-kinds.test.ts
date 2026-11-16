// @vitest-environment node
/**
 * SC-004 (feature 012, task T041, FR-022): across the shared authorization scenarios, taking the rule kinds away
 * never turns a request that was denied into one that's allowed. Each stored rule's Cedar is replaced as loading does
 * it without the kinds: an Allow with a condition is left out, and a Deny applies without it.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadCedar } from "../../../src/server/authz/engine.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { effectivePolicyText, indexBundle } from "../../../src/server/authz/snapshot.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { decideWith, requestInput, scenarioBundle, scenarioIds } from "../../authz/fixtures.ts";
import { SCENARIOS } from "../../authz/scenarios.ts";
import { testExtension } from "../../extensions/test-extension.ts";

describe("taking rule kinds away (SC-004)", () => {
  const withKinds = buildDefinition([demoModule], [testExtension]);
  const withoutKinds = buildDefinition([demoModule]);
  beforeAll(async () => {
    await loadCedar();
  });

  for (const scenario of SCENARIOS) {
    it(`never allows what "${scenario.name}" denied`, () => {
      const ids = scenarioIds(scenario);
      const before = scenarioBundle(withKinds, scenario);
      const after = structuredClone(before);
      for (const [key, set] of Object.entries(scenario.sets)) {
        const setId = ids.set(key);
        const kind = set.kind ?? "role";
        const guardrail = {
          apps: set.apps === "all" || !set.apps ? ("all" as const) : set.apps.map(ids.app),
          exemptRoleIds: (set.exempt ?? []).map(ids.role),
        };
        set.rules.forEach((original, index) => {
          // As scenarioBundle does: scenarios name Apps by key, and rules hold real ids.
          const rule =
            original.scope.kind === "apps"
              ? { ...original, scope: { kind: "apps" as const, appIds: original.scope.appIds.map(ids.app) } }
              : original;
          const policyId = ids.policy(key, index);
          const text = after.policies[policyId];
          if (text === undefined) return;
          const effective = effectivePolicyText(
            withoutKinds,
            { id: setId, kind, orgId: ids.org, guardrail },
            ids.org,
            rule,
            text,
          );
          if (effective === null) {
            delete after.policies[policyId];
            for (const list of Object.values(after.permissionSets)) {
              const at = list.indexOf(policyId);
              if (at !== -1) list.splice(at, 1);
            }
            after.guardrails = after.guardrails.filter((guardrail) => guardrail.policy !== policyId);
          } else {
            after.policies[policyId] = effective;
          }
        });
      }
      const original = indexBundle(before);
      const reduced = indexBundle(after);
      for (const request of scenario.requests) {
        const input = requestInput(scenario, request);
        const was = decideWith(original, input).decision;
        const now = decideWith(reduced, input).decision;
        if (was !== "allow")
          expect({ name: request.name, allowed: now === "allow" }).toEqual({ name: request.name, allowed: false });
      }
    });
  }
});
