// @vitest-environment node
/**
 * The permission set compiler (004 task T010, research R5): each rule shape compiles to the expected Cedar text, and
 * every output validates against the combined schema.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CompileError, compileRule, SYSTEM_POLICY_TEXT } from "../../../src/server/authz/compiler.ts";
import { loadCedar, validatePolicies } from "../../../src/server/authz/engine.ts";
import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";

const SET = "0191a000-0000-7000-8000-000000000001";
const ORG = "0191a000-0000-7000-8000-0000000000aa";
const APP_A = "0191a000-0000-7000-8000-0000000000a1";
const APP_B = "0191a000-0000-7000-8000-0000000000a2";
const ROLE = "0191a000-0000-7000-8000-0000000000f1";

const definition = buildDefinition([demoModule]);
const role = { kind: "role", setId: SET } as const;
const rule = (overrides: Partial<PermissionRule>): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [],
  ...overrides,
});

describe("compiler", () => {
  beforeAll(async () => {
    await loadCedar();
  });

  const compiled: Record<string, string> = {};
  const compile = (name: string, ...args: Parameters<typeof compileRule>) => {
    const text = compileRule(...args);
    compiled[name] = text;
    return text;
  };

  it("compiles one action, a list, all actions and a declared group", () => {
    expect(compile("one", definition, rule({}), role)).toBe(
      `permit (\n  principal in platform::PermissionSet::"${SET}",\n  action in platform::Action::"demo:project:read",\n  resource is demo::Project\n);`,
    );
    expect(
      compile("list", definition, rule({ actions: ["demo:project:read", "demo:project:update"] }), role),
    ).toContain('action in [platform::Action::"demo:project:read", platform::Action::"demo:project:update"]');
    expect(compile("all", definition, rule({ actions: "all" }), role)).toContain(
      'action in platform::Action::"demo:project:*"',
    );
    expect(compile("group", definition, rule({ actions: ["demo:read-all"] }), role)).toContain(
      'action in platform::Action::"demo:read-all"',
    );
  });

  it("narrows to chosen Apps and chosen resources, and leaves the assigned scope alone", () => {
    expect(compile("apps", definition, rule({ scope: { kind: "apps", appIds: [APP_A, APP_B] } }), role)).toContain(
      `when { (resource in platform::App::"${APP_A}" || resource in platform::App::"${APP_B}") }`,
    );
    expect(
      compile("resources", definition, rule({ scope: { kind: "resources", resourceIds: ["p1"] } }), role),
    ).toContain('when { resource == demo::Project::"p1" }');
    expect(compiled.one).not.toContain("when");
  });

  it("compiles each condition through its rule kind, in brackets, joined with and", () => {
    const text = compile(
      "conditions",
      definition,
      rule({
        conditions: [
          { kind: "attribute", name: "environment", values: ["sandbox"] },
          { kind: "tag", key: "team", values: ["data", "ops"] },
          { kind: "createdByMe" },
        ],
      }),
      role,
    );
    expect(text).toContain('resource has environment && resource.environment == "sandbox"');
    expect(text).toContain('resource.hasTag("team") && ["data", "ops"].contains(resource.getTag("team"))');
    expect(text).toContain("resource has createdBy && resource.createdBy == principal");
    expect(text.match(/ && /g)?.length).toBe(5);
    expect(
      compile(
        "oneOf",
        definition,
        rule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox", "production"] }] }),
        role,
      ),
    ).toContain('["sandbox", "production"].contains(resource.environment)');
  });

  it("compiles guardrails for the whole org or chosen Apps, with and without exemptions", () => {
    const guardrail = (apps: "all" | string[], exemptRoleIds: string[] = []) =>
      ({ kind: "guardrail", setId: SET, orgId: ORG, guardrail: { apps, exemptRoleIds } }) as const;
    const deny = rule({
      effect: "deny",
      actions: ["demo:project:delete"],
      conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
    });
    const whole = compile("guardrail", definition, deny, guardrail("all"));
    expect(whole).toMatch(/^forbid \(\n {2}principal,/);
    expect(whole).toContain(`when { resource in platform::Org::"${ORG}" && (resource has environment`);
    expect(whole).not.toContain("unless");
    const exempt = compile("guardrailExempt", definition, deny, guardrail([APP_A], [ROLE]));
    expect(exempt).toContain(`resource in platform::App::"${APP_A}"`);
    expect(exempt).toContain(`unless { principal in platform::Role::"${ROLE}" }`);
    expect(() => compileRule(definition, rule({}), guardrail("all"))).toThrow(CompileError);
  });

  it("compiles built-in everything rules", () => {
    const everything = rule({ module: "*", resourceType: "*", actions: "all", except: ["platform:org:delete"] });
    const text = compile("everything", definition, everything, role);
    expect(text).toContain("  action,\n  resource\n)");
    expect(text).toContain('unless { action in [platform::Action::"platform:org:delete"] }');
  });

  it("refuses names the definition doesn't have", () => {
    expect(() => compileRule(definition, rule({ actions: ["demo:project:fly"] }), role)).toThrow(CompileError);
    expect(() => compileRule(definition, rule({ resourceType: "Spaceship" }), role)).toThrow(CompileError);
    expect(() =>
      compileRule(definition, rule({ conditions: [{ kind: "attribute", name: "colour", values: ["red"] }] }), role),
    ).toThrow(CompileError);
    expect(() =>
      compileRule(
        definition,
        rule({
          module: "platform",
          resourceType: "App",
          actions: ["platform:app:read"],
          conditions: [{ kind: "createdByMe" }],
        }),
        role,
      ),
    ).toThrow(CompileError);
  });

  it("refuses a condition kind core-platform doesn't have, and a value the attribute doesn't allow", () => {
    expect(() => compileRule(definition, rule({ conditions: [{ kind: "region" }] }), role)).toThrow(
      "region isn't an available condition",
    );
    expect(() =>
      compileRule(definition, rule({ conditions: [{ kind: "attribute", name: "environment", values: ["a"] }] }), role),
    ).toThrow(`"a" isn't a possible environment`);
  });

  it("escapes values", () => {
    expect(
      compileRule(definition, rule({ conditions: [{ kind: "tag", key: 'k"1', values: ['a"b\\c'] }] }), role),
    ).toContain('resource.hasTag("k\\"1") && resource.getTag("k\\"1") == "a\\"b\\\\c"');
  });

  it("validates every output against the combined schema", () => {
    const policies = { ...compiled, ...SYSTEM_POLICY_TEXT };
    expect(Object.keys(compiled).length).toBeGreaterThan(10);
    expect(validatePolicies(definition.schema, policies)).toEqual([]);
  });
});
