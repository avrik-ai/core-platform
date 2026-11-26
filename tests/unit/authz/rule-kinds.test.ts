// @vitest-environment node
/**
 * Rule kinds: a kind's expression is joined into its rule's `when { … }` in brackets, so it can only narrow the rule;
 * an expression that would end the policy or start another is refused; and summaries, coverage and witnesses come from
 * the kind.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { CompileError, compileRule } from "../../../src/server/authz/compiler.ts";
import { loadCedar, validatePolicies } from "../../../src/server/authz/engine.ts";
import {
  conditionCovers,
  conditionWitnesses,
  conditionWords,
  isContainedExpression,
  type RuleKind,
} from "../../../src/server/authz/rule-kinds.ts";
import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";

const SET = "0191a000-0000-7000-8000-000000000001";
const definition = buildDefinition([demoModule]);
const rule = (conditions: PermissionRule["conditions"]): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions,
});

/** A definition with one more kind, which compiles to whatever `expression` is. */
function hostile(expression: string) {
  const kind: RuleKind = {
    kind: "hostile",
    label: "Hostile",
    fields: [{ name: "x", label: "X", type: "none" }],
    schema: z.object({ kind: z.literal("hostile") }) as never,
    problems: () => [],
    compile: () => expression,
    summary: () => "anything",
    covers: () => false,
    witnesses: () => [],
  };
  const hostileDefinition = buildDefinition([demoModule]);
  hostileDefinition.ruleKinds.set(kind.kind, kind);
  return hostileDefinition;
}

describe("rule kinds", () => {
  beforeAll(async () => {
    await loadCedar();
  });

  it("join each expression into the rule's when clause, in brackets", () => {
    const text = compileRule(definition, rule([{ kind: "createdByMe" }]), { kind: "role", setId: SET });
    expect(text).toContain("when { (resource has createdBy && resource.createdBy == principal) }");
    expect(validatePolicies(definition.schema, { one: text })).toEqual([]);
  });

  it("tell contained expressions from ones that escape the clause", () => {
    expect(isContainedExpression('resource.a == "}; permit (principal, action, resource);"')).toBe(true);
    expect(isContainedExpression("[1, 2].contains(resource.a)")).toBe(true);
    expect(isContainedExpression("true }; permit (principal, action, resource) when { true")).toBe(false);
    expect(isContainedExpression("true; permit (principal, action, resource)")).toBe(false);
    expect(isContainedExpression("(true")).toBe(false);
    expect(isContainedExpression('"unterminated')).toBe(false);
    expect(isContainedExpression("  ")).toBe(false);
  });

  it("refuse a kind whose expression would end the policy or start another", () => {
    for (const expression of [
      "true }; permit (principal, action, resource) when { true",
      "true; permit (principal, action, resource)",
      "(true",
    ]) {
      expect(() => compileRule(hostile(expression), rule([{ kind: "hostile" }]), { kind: "role", setId: SET })).toThrow(
        CompileError,
      );
    }
  });

  it("give summaries, coverage and witnesses from the kind", () => {
    const type = definition.modules.get("demo")?.resourceTypes.get("Project");
    const sandbox = { kind: "attribute", name: "environment", values: ["sandbox"] };
    const both = { kind: "attribute", name: "environment", values: ["sandbox", "production"] };
    expect(conditionWords(definition, sandbox, type)).toBe("Environment is Sandbox");
    expect(conditionCovers(definition, both, sandbox)).toBe(true);
    expect(conditionCovers(definition, sandbox, both)).toBe(false);
    expect(conditionCovers(definition, sandbox, { kind: "createdByMe" })).toBe(false);
    expect(conditionWitnesses(definition, both)).toEqual([
      { attributes: { environment: "sandbox" } },
      { attributes: { environment: "production" } },
    ]);
    expect(conditionWitnesses(definition, { kind: "unknown" })).toEqual([]);
  });
});
