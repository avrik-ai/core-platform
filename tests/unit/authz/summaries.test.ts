// @vitest-environment node
/**
 * Plain-language summaries, changes, problems and warnings (004 task T041, research R10, FR-024, FR-025). Nothing here
 * may contain Cedar.
 */
import { describe, expect, it } from "vitest";

import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import {
  diffRules,
  markersFor,
  problemsFor,
  summarizeRule,
  summarizeSet,
  warningsFor,
} from "../../../src/server/authz/summaries.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";

const definition = buildDefinition([demoModule]);
const APP = "0191a000-0000-7000-8000-0000000000a1";
const ROLE = "0191a000-0000-7000-8000-0000000000f1";
const names = { apps: { [APP]: "Sales" }, roles: { [ROLE]: "Database Admin" } };
const rule = (overrides: Partial<PermissionRule> = {}): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [],
  ...overrides,
});
const noCedar = (text: string) => expect(text).not.toMatch(/permit|forbid|principal|resource in|::/);

describe("summaries", () => {
  it("describes each rule shape with module labels", () => {
    expect(summarizeRule(definition, rule())).toBe("Allow: View projects, everywhere this role is assigned.");
    expect(summarizeRule(definition, rule({ actions: "all" }))).toBe(
      "Allow: every action on projects, everywhere this role is assigned.",
    );
    expect(summarizeRule(definition, rule({ actions: ["demo:read-all", "demo:project:update"] }))).toBe(
      "Allow: Read everything and Edit projects, everywhere this role is assigned.",
    );
    expect(summarizeRule(definition, rule({ scope: { kind: "apps", appIds: [APP] } }), { names })).toBe(
      "Allow: View projects, in App Sales, where this role is assigned.",
    );
    expect(summarizeRule(definition, rule({ scope: { kind: "resources", resourceIds: ["p1", "p2"] } }))).toBe(
      "Allow: View projects, on project p1 or p2, where this role is assigned.",
    );
    expect(
      summarizeRule(
        definition,
        rule({ module: "*", resourceType: "*", actions: "all", except: ["platform:org:delete"] }),
      ),
    ).toBe("Allow: everything in the org, except Remove the org, everywhere this role is assigned.");
  });

  it("describes conditions, and that a missing attribute doesn't match", () => {
    const text = summarizeRule(
      definition,
      rule({
        conditions: [
          { kind: "attribute", name: "environment", values: ["sandbox", "production"] },
          { kind: "tag", key: "team", values: ["data"] },
          { kind: "createdByMe" },
        ],
      }),
    );
    expect(text).toBe(
      "Allow: View projects, everywhere this role is assigned, where Environment is Sandbox or Production, tag team is data and they created it. This applies only to projects with an environment.",
    );
    noCedar(text);
  });

  it("describes guardrails, their scope and exempt roles", () => {
    const deny = rule({
      effect: "deny",
      actions: ["demo:project:delete"],
      conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
    });
    const lines = summarizeSet(
      definition,
      { kind: "guardrail", rules: [deny], guardrail: { apps: "all", exemptRoleIds: [ROLE] } },
      names,
    );
    expect(lines[0]).toBe(
      "Deny: Delete projects, in the whole org, where Environment is Production. This applies only to projects with an environment.",
    );
    expect(lines[1]).toBe("Exempt roles: Database Admin. Everyone else is denied by this guardrail.");
    expect(
      summarizeSet(
        definition,
        { kind: "guardrail", rules: [deny], guardrail: { apps: [APP], exemptRoleIds: [] } },
        names,
      ),
    ).toEqual([expect.stringContaining("in App Sales"), "No roles are exempt."]);
  });

  it("lists added, removed and changed rules", () => {
    const before = { kind: "role" as const, rules: [rule(), rule({ actions: ["demo:project:update"] })] };
    const after = {
      kind: "role" as const,
      rules: [
        rule(),
        rule({ actions: ["demo:project:delete"] }),
        rule({ resourceType: "Document", actions: ["demo:document:read"] }),
      ],
    };
    const changes = diffRules(definition, before, after);
    expect(changes.map((change) => change.kind)).toEqual(["changed", "added"]);
    expect(changes[0]?.summary).toContain("Edit projects");
    expect(changes[0]?.summary).toContain("Now: Allow: Delete projects");
    expect(diffRules(definition, null, before).map((change) => change.kind)).toEqual(["added", "added"]);
    expect(diffRules(definition, after, before).map((change) => change.kind)).toEqual(["changed", "removed"]);
  });

  it("explains problems in plain words", () => {
    const problems = (rules: PermissionRule[], kind: "role" | "guardrail" = "role") =>
      problemsFor(definition, { kind, rules });
    expect(problems([rule({ module: "nope" })])).toEqual([
      'Rule 1: the module "nope" isn\'t installed in this console.',
    ]);
    expect(problems([rule({ resourceType: "Ship" })])).toEqual(['Rule 1: Demo has no resource type "Ship".']);
    expect(problems([rule({ actions: ["demo:document:read"] })])).toEqual([
      'Rule 1: "View documents" doesn\'t apply to projects.',
    ]);
    expect(problems([rule({ conditions: [{ kind: "attribute", name: "colour", values: ["red"] }] })])).toEqual([
      'Rule 1: projects have no "colour" to test.',
    ]);
    expect(problems([rule({ conditions: [{ kind: "attribute", name: "environment", values: ["moon"] }] })])).toEqual([
      'Rule 1: "moon" isn\'t a possible environment.',
    ]);
    expect(
      problems([
        rule({
          conditions: [
            { kind: "attribute", name: "environment", values: ["sandbox"] },
            { kind: "attribute", name: "environment", values: ["production"] },
          ],
        }),
      ]),
    ).toEqual(["Rule 1 can never match: environment can't be sandbox and production at once."]);
    expect(problems([rule()], "guardrail")).toEqual(["Rule 1: guardrails can only deny."]);
    expect(problems([rule(), rule({ effect: "deny" })])).toEqual([
      "Rule 1 allows only what rule 2 denies, so it can never take effect. Remove one of them.",
    ]);
    expect(problems([rule({ module: "*", resourceType: "*", actions: "all" })])).toEqual([
      'Rule 1: "everything" rules are only for built-in roles. Choose a module.',
    ]);
    for (const problem of problems([rule({ actions: ["demo:document:read"] }), rule({ module: "nope" })]))
      noCedar(problem);
  });

  it("warns about rules naming Apps where none of the set's roles are assigned", () => {
    const draft = { kind: "role" as const, rules: [rule({ scope: { kind: "apps", appIds: [APP] } })] };
    expect(warningsFor(draft, new Set(["other"]), names)).toEqual([
      "Rule 1 names App Sales, where no role including this set is assigned, so it has no effect there.",
    ]);
    expect(warningsFor(draft, new Set([APP]), names)).toEqual([]);
    expect(warningsFor(draft, "all", names)).toEqual([]);
  });

  it("marks rules naming modules and actions this console doesn't have", () => {
    expect(markersFor(definition, [rule(), rule({ module: "gone" }), rule({ actions: ["demo:project:fly"] })])).toEqual(
      [
        { ruleIndex: 1, reason: "Module not installed" },
        { ruleIndex: 2, reason: "Action no longer declared: demo:project:fly" },
      ],
    );
  });
});
