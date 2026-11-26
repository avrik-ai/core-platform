// @vitest-environment node
/**
 * Failing closed for unavailable rules: a stored rule whose condition kind, action or resource type isn't available is
 * left out when it's an Allow, and applies without its conditions when it's a Deny. Readers mark it unavailable
 * instead of throwing. `withoutKinds` stands for a definition that doesn't know the stored kind.
 */
import { describe, expect, it } from "vitest";

import { compileRule } from "../../../src/server/authz/compiler.ts";
import { ruleAvailable } from "../../../src/server/authz/rule-kinds.ts";
import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { effectivePolicyText } from "../../../src/server/authz/snapshot.ts";
import { summarizeRule } from "../../../src/server/authz/summaries.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";

const SET = "0191a000-0000-7000-8000-000000000001";
const ORG = "0191a000-0000-7000-8000-0000000000aa";
const withKinds = buildDefinition([demoModule]);
const withoutKinds = buildDefinition([demoModule]);
withoutKinds.ruleKinds.clear();
const role = { id: SET, kind: "role", orgId: ORG, guardrail: null };
const rule = (overrides: Partial<PermissionRule> = {}): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }],
  ...overrides,
});

describe("unavailable rules", () => {
  it("are available only when every kind, action and resource type exists", () => {
    expect(ruleAvailable(withKinds, rule())).toBe(true);
    expect(ruleAvailable(withoutKinds, rule())).toBe(false);
    expect(ruleAvailable(withKinds, rule({ actions: ["demo:project:fly"] }))).toBe(false);
    expect(ruleAvailable(withKinds, rule({ resourceType: "Spaceship" }))).toBe(false);
    expect(ruleAvailable(withKinds, { effect: "allow" })).toBe(false);
    expect(ruleAvailable(withKinds, rule({ conditions: [{ kind: "region" }] }))).toBe(false);
  });

  it("are unavailable when a condition no longer fits its type, or has an invalid shape", () => {
    const fits = (conditions: PermissionRule["conditions"], overrides: Partial<PermissionRule> = {}) =>
      ruleAvailable(withKinds, rule({ conditions, ...overrides }));
    expect(fits([{ kind: "attribute", name: "environment", values: ["sandbox", "production"] }])).toBe(true);
    // A value, or an attribute, the module doesn't declare.
    expect(fits([{ kind: "attribute", name: "environment", values: ["staging"] }])).toBe(false);
    expect(fits([{ kind: "attribute", name: "colour", values: ["red"] }])).toBe(false);
    // Tags on a type without them, and the creator on a platform type, which records none.
    expect(fits([{ kind: "tag", key: "team", values: ["data"] }])).toBe(true);
    expect(fits([{ kind: "tag", key: "team", values: ["data"] }], { resourceType: "CloudAccount" })).toBe(false);
    expect(
      fits([{ kind: "createdByMe" }], { module: "platform", resourceType: "App", actions: ["platform:app:read"] }),
    ).toBe(false);
    // A known kind with fields its schema refuses.
    expect(fits([{ kind: "attribute", name: "environment", values: [] }])).toBe(false);
    expect(fits([{ kind: "tag", key: "team" }])).toBe(false);
  });

  it("read as unavailable, with the reason, when a condition no longer fits", () => {
    const words = summarizeRule(
      withKinds,
      rule({ conditions: [{ kind: "attribute", name: "environment", values: ["staging"] }] }),
    );
    expect(words).toContain(`where an unavailable condition ("staging" isn't a possible environment)`);
  });

  it("keep their stored text when available", () => {
    const text = compileRule(withKinds, rule(), { kind: "role", setId: SET });
    expect(effectivePolicyText(withKinds, role, ORG, rule(), text)).toBe(text);
  });

  it("leave an Allow out, and widen a Deny to apply without its conditions", () => {
    const allow = rule();
    const text = compileRule(withKinds, allow, { kind: "role", setId: SET });
    expect(effectivePolicyText(withoutKinds, role, ORG, allow, text)).toBeNull();
    const deny = rule({ effect: "deny" });
    const denyText = compileRule(withKinds, deny, { kind: "role", setId: SET });
    const widened = effectivePolicyText(withoutKinds, role, ORG, deny, denyText);
    expect(widened).toMatch(/^forbid/);
    expect(widened).not.toContain("environment");
    expect(widened).toBe(compileRule(withoutKinds, { ...deny, conditions: [] }, { kind: "role", setId: SET }));
  });

  it("widen a guardrail Deny the same way, keeping its Apps and exemptions", () => {
    const guardrail = { id: SET, kind: "guardrail", orgId: ORG, guardrail: { apps: "all", exemptRoleIds: [] } };
    const deny = rule({ effect: "deny" });
    const target = {
      kind: "guardrail" as const,
      setId: SET,
      orgId: ORG,
      guardrail: { apps: "all" as const, exemptRoleIds: [] as string[] },
    };
    const text = compileRule(withKinds, deny, target);
    const widened = effectivePolicyText(withoutKinds, guardrail, ORG, deny, text);
    expect(widened).toContain(`resource in platform::Org::"${ORG}"`);
    expect(widened).not.toContain("environment");
  });

  it("keep a Deny that can't be compiled even without conditions, which still denies", () => {
    const deny = rule({ effect: "deny", actions: ["demo:project:fly"], conditions: [] });
    expect(effectivePolicyText(withKinds, role, ORG, deny, "forbid (principal, action, resource);")).toBe(
      "forbid (principal, action, resource);",
    );
  });

  it("are summarized with an unavailable condition instead of throwing", () => {
    expect(summarizeRule(withoutKinds, rule())).toContain("where an unavailable condition");
  });
});
