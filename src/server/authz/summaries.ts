/**
 * Plain-language summaries, changes, problems, warnings and markers for permission sets (research R10, FR-024,
 * FR-025). Everything here is generated from the builder's rules and the modules' labels, never from Cedar, so no
 * policy language reaches an admin.
 */
import "server-only";

import { stableJson } from "./builtins";
import type { GuardrailSettings, PermissionCondition, PermissionRule } from "./rules";
import { type AuthzDefinition, actionsInGroup, type DefinedResourceType } from "./schema";

export type Names = {
  apps?: Record<string, string>;
  roles?: Record<string, string>;
};

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

function joinWords(words: string[], last = "and"): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}

function typeOf(definition: AuthzDefinition, rule: PermissionRule): DefinedResourceType | undefined {
  return definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
}

function plural(type: DefinedResourceType | undefined, fallback: string): string {
  const label = type ? lower(type.label) : fallback;
  return label.endsWith("s") ? label : `${label}s`;
}

function actionWords(definition: AuthzDefinition, rule: PermissionRule, type: DefinedResourceType | undefined): string {
  if (rule.module === "*") {
    const except = (rule.except ?? []).map((id) => definition.actions.get(id)?.label ?? id);
    return except.length ? `everything in the org, except ${joinWords(except)}` : "everything in the org";
  }
  if (rule.actions === "all") return `every action on ${plural(type, rule.resourceType)}`;
  return joinWords(
    rule.actions.map((id) => definition.actions.get(id)?.label ?? definition.groups.get(id)?.label ?? id),
  );
}

function valueLabel(type: DefinedResourceType | undefined, attribute: string, value: string): string {
  return type?.attributes[attribute]?.values?.find((option) => option.value === value)?.label ?? value;
}

function conditionWords(condition: PermissionCondition, type: DefinedResourceType | undefined): string {
  if (condition.kind === "attribute") {
    const name = type?.attributes[condition.name]?.label ?? condition.name;
    return `${name} is ${joinWords(
      condition.values.map((value) => valueLabel(type, condition.name, value)),
      "or",
    )}`;
  }
  if (condition.kind === "tag") return `tag ${condition.key} is ${joinWords(condition.values, "or")}`;
  return "they created it";
}

function scopeWords(
  rule: PermissionRule,
  type: DefinedResourceType | undefined,
  kind: "role" | "guardrail",
  names: Names,
  guardrail?: GuardrailSettings,
): string {
  const app = (id: string) => `App ${names.apps?.[id] ?? id}`;
  const where =
    kind === "role"
      ? "everywhere this role is assigned"
      : guardrail?.apps === "all" || !guardrail
        ? "in the whole org"
        : `in ${joinWords(guardrail.apps.map(app), "or")}`;
  if (rule.scope.kind === "assigned") return where;
  if (rule.scope.kind === "apps") {
    const apps = `in ${joinWords(rule.scope.appIds.map(app), "or")}`;
    return kind === "role" ? `${apps}, where this role is assigned` : apps;
  }
  const label = type ? lower(type.label) : rule.resourceType;
  const resources = `on ${label} ${joinWords(rule.scope.resourceIds, "or")}`;
  return kind === "role" ? `${resources}, where this role is assigned` : resources;
}

/** One sentence for one rule. */
export function summarizeRule(
  definition: AuthzDefinition,
  rule: PermissionRule,
  options: { kind?: "role" | "guardrail"; names?: Names; guardrail?: GuardrailSettings } = {},
): string {
  const type = typeOf(definition, rule);
  const effect = rule.effect === "allow" ? "Allow" : "Deny";
  const parts = [
    `${effect}: ${actionWords(definition, rule, type)}, ${scopeWords(rule, type, options.kind ?? "role", options.names ?? {}, options.guardrail)}`,
  ];
  const conditions = rule.conditions ?? [];
  if (conditions.length > 0)
    parts.push(`, where ${joinWords(conditions.map((condition) => conditionWords(condition, type)))}`);
  let sentence = `${parts.join("")}.`;
  const attributes = conditions.filter((condition) => condition.kind === "attribute");
  for (const condition of attributes) {
    const name = lower(type?.attributes[condition.name]?.label ?? condition.name);
    sentence += ` This applies only to ${plural(type, rule.resourceType)} with ${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}.`;
  }
  return sentence;
}

export type SetDraft = {
  kind: "role" | "guardrail";
  rules: PermissionRule[];
  guardrail?: GuardrailSettings | undefined;
};

/** The plain-language summary of a whole permission set or guardrail (FR-024). */
export function summarizeSet(definition: AuthzDefinition, draft: SetDraft, names: Names = {}): string[] {
  const lines = draft.rules.map((rule) =>
    summarizeRule(definition, rule, {
      kind: draft.kind,
      names,
      ...(draft.guardrail ? { guardrail: draft.guardrail } : {}),
    }),
  );
  if (draft.kind === "guardrail") {
    const exempt = (draft.guardrail?.exemptRoleIds ?? []).map((id) => names.roles?.[id] ?? id);
    lines.push(
      exempt.length
        ? `Exempt roles: ${joinWords(exempt)}. Everyone else is denied by this guardrail.`
        : "No roles are exempt.",
    );
  }
  return lines;
}

export type Change = { kind: "added" | "removed" | "changed"; summary: string };

/** What changed between two versions, rule by rule (FR-024). */
export function diffRules(
  definition: AuthzDefinition,
  before: SetDraft | null,
  after: SetDraft,
  names: Names = {},
): Change[] {
  const say = (draft: SetDraft, rule: PermissionRule) =>
    summarizeRule(definition, rule, {
      kind: draft.kind,
      names,
      ...(draft.guardrail ? { guardrail: draft.guardrail } : {}),
    });
  if (!before) return after.rules.map((rule) => ({ kind: "added" as const, summary: say(after, rule) }));
  const remaining = [...before.rules];
  const added: PermissionRule[] = [];
  for (const rule of after.rules) {
    const index = remaining.findIndex((old) => stableJson(old) === stableJson(rule));
    if (index >= 0) remaining.splice(index, 1);
    else added.push(rule);
  }
  const changes: Change[] = [];
  const paired = Math.min(added.length, remaining.length);
  for (let i = 0; i < paired; i++) {
    changes.push({
      kind: "changed",
      summary: `${say(before, remaining[i] as PermissionRule)} Now: ${say(after, added[i] as PermissionRule)}`,
    });
  }
  for (const rule of added.slice(paired)) changes.push({ kind: "added", summary: say(after, rule) });
  for (const rule of remaining.slice(paired)) changes.push({ kind: "removed", summary: say(before, rule) });
  if (before.kind === "guardrail" && stableJson(before.guardrail) !== stableJson(after.guardrail)) {
    changes.push({ kind: "changed", summary: summarizeSet(definition, { ...after, rules: [] }, names).join(" ") });
  }
  return changes;
}

function expandActions(definition: AuthzDefinition, rule: PermissionRule): Set<string> {
  if (rule.module === "*") return new Set(definition.actions.keys());
  const type = typeOf(definition, rule);
  if (rule.actions === "all") {
    return new Set(
      [...definition.actions.values()]
        .filter((a) => a.module === rule.module && type && a.resourceTypes.includes(type.name))
        .map((a) => a.id),
    );
  }
  const out = new Set<string>();
  for (const id of rule.actions) {
    if (definition.groups.has(id)) for (const action of actionsInGroup(definition, id)) out.add(action);
    else out.add(id);
  }
  return out;
}

function conditionSubset(narrow: PermissionCondition[], broad: PermissionCondition[]): boolean {
  // Every condition of `broad` (the Deny) is implied by `narrow` (the Allow).
  return broad.every((condition) =>
    narrow.some((other) => {
      if (condition.kind !== other.kind) return false;
      if (condition.kind === "createdByMe") return true;
      if (condition.kind === "attribute" && other.kind === "attribute") {
        return condition.name === other.name && other.values.every((value) => condition.values.includes(value));
      }
      if (condition.kind === "tag" && other.kind === "tag") {
        return condition.key === other.key && other.values.every((value) => condition.values.includes(value));
      }
      return false;
    }),
  );
}

function scopeCovers(deny: PermissionRule, allow: PermissionRule): boolean {
  if (deny.scope.kind === "assigned") return true;
  if (deny.scope.kind === "apps" && allow.scope.kind === "apps")
    return allow.scope.appIds.every((id) => (deny.scope as { appIds: string[] }).appIds.includes(id));
  if (deny.scope.kind === "resources" && allow.scope.kind === "resources") {
    return allow.scope.resourceIds.every((id) => (deny.scope as { resourceIds: string[] }).resourceIds.includes(id));
  }
  return false;
}

/**
 * Why a draft can't be saved, in plain language (FR-025). Empty when it can be. Shape problems (counts, lengths) are
 * caught earlier by the Zod schema.
 */
export function problemsFor(
  definition: AuthzDefinition,
  draft: SetDraft,
  options: { builtIn?: boolean } = {},
): string[] {
  const problems: string[] = [];
  draft.rules.forEach((rule, index) => {
    const n = `Rule ${index + 1}`;
    if (rule.module === "*") {
      if (!options.builtIn) problems.push(`${n}: "everything" rules are only for built-in roles. Choose a module.`);
      return;
    }
    const module = definition.modules.get(rule.module);
    if (!module) {
      problems.push(`${n}: the module "${rule.module}" isn't installed in this console.`);
      return;
    }
    const type = module.resourceTypes.get(rule.resourceType);
    if (!type) {
      problems.push(`${n}: ${module.label} has no resource type "${rule.resourceType}".`);
      return;
    }
    if (draft.kind === "guardrail" && rule.effect !== "deny") problems.push(`${n}: guardrails can only deny.`);
    if (rule.except) problems.push(`${n}: only built-in rules can leave actions out.`);
    if (rule.actions !== "all") {
      for (const id of rule.actions) {
        const action = definition.actions.get(id);
        const group = definition.groups.get(id);
        if (!action && !group) problems.push(`${n}: "${id}" isn't an action ${module.label} declares.`);
        else if (action && (action.module !== rule.module || !action.resourceTypes.includes(type.name))) {
          problems.push(`${n}: "${action.label}" doesn't apply to ${plural(type, type.name)}.`);
        } else if (
          group &&
          !actionsInGroup(definition, id).some((member) =>
            definition.actions.get(member)?.resourceTypes.includes(type.name),
          )
        ) {
          problems.push(`${n}: "${group.label}" has no actions on ${plural(type, type.name)}.`);
        }
      }
    }
    const seen = new Map<string, string[]>();
    for (const condition of rule.conditions ?? []) {
      if (condition.kind === "attribute") {
        const attribute = type.attributes[condition.name];
        if (!attribute) {
          problems.push(`${n}: ${plural(type, type.name)} have no "${condition.name}" to test.`);
          continue;
        }
        const allowed = attribute.values?.map((option) => option.value);
        for (const value of condition.values) {
          if (allowed && !allowed.includes(value))
            problems.push(`${n}: "${value}" isn't a possible ${lower(attribute.label)}.`);
        }
        const key = `attribute:${condition.name}`;
        const previous = seen.get(key);
        if (previous && !previous.some((value) => condition.values.includes(value))) {
          problems.push(
            `${n} can never match: ${lower(attribute.label)} can't be ${joinWords(previous, "or")} and ${joinWords(condition.values, "or")} at once.`,
          );
        }
        seen.set(key, condition.values);
      } else if (condition.kind === "tag") {
        if (!type.tags) problems.push(`${n}: ${plural(type, type.name)} don't have tags.`);
        const key = `tag:${condition.key}`;
        const previous = seen.get(key);
        if (previous && !previous.some((value) => condition.values.includes(value))) {
          problems.push(
            `${n} can never match: tag ${condition.key} can't be ${joinWords(previous, "or")} and ${joinWords(condition.values, "or")} at once.`,
          );
        }
        seen.set(key, condition.values);
      } else if (type.module === "platform") {
        problems.push(`${n}: ${plural(type, type.name)} don't record who created them.`);
      }
    }
  });
  if (problems.length > 0) return problems;
  // An Allow wholly covered by a Deny in the same set contradicts it (US4 scenario 7).
  draft.rules.forEach((allow, i) => {
    if (allow.effect !== "allow") return;
    draft.rules.forEach((deny, j) => {
      if (deny.effect !== "deny" || deny.module !== allow.module || deny.resourceType !== allow.resourceType) return;
      const allowed = expandActions(definition, allow);
      const denied = expandActions(definition, deny);
      if (
        [...allowed].every((id) => denied.has(id)) &&
        scopeCovers(deny, allow) &&
        conditionSubset(allow.conditions ?? [], deny.conditions ?? [])
      ) {
        problems.push(
          `Rule ${i + 1} allows only what rule ${j + 1} denies, so it can never take effect. Remove one of them.`,
        );
      }
    });
  });
  return problems;
}

/** Warnings that don't stop a save, such as a rule naming Apps where none of its roles are assigned (FR-006a). */
export function warningsFor(draft: SetDraft, assignedApps: "all" | Set<string> | null, names: Names = {}): string[] {
  if (draft.kind !== "role" || assignedApps === null || assignedApps === "all") return [];
  const warnings: string[] = [];
  draft.rules.forEach((rule, index) => {
    if (rule.scope.kind !== "apps") return;
    const outside = rule.scope.appIds.filter((id) => !assignedApps.has(id));
    if (outside.length === rule.scope.appIds.length) {
      warnings.push(
        `Rule ${index + 1} names ${joinWords(outside.map((id) => `App ${names.apps?.[id] ?? id}`))}, where no role including this set is assigned, so it has no effect there.`,
      );
    }
  });
  return warnings;
}

export type Marker = { ruleIndex: number; reason: string };

/** Rules naming things this console no longer has (spec Edge Cases). Their policies stay; they're shown read-only. */
export function markersFor(definition: AuthzDefinition, rules: PermissionRule[]): Marker[] {
  const markers: Marker[] = [];
  rules.forEach((rule, ruleIndex) => {
    if (rule.module === "*") return;
    const module = definition.modules.get(rule.module);
    if (!module) {
      markers.push({ ruleIndex, reason: "Module not installed" });
      return;
    }
    if (!module.resourceTypes.has(rule.resourceType)) {
      markers.push({ ruleIndex, reason: "Resource type no longer declared" });
      return;
    }
    if (rule.actions !== "all") {
      const missing = rule.actions.filter((id) => !definition.actions.has(id) && !definition.groups.has(id));
      if (missing.length) markers.push({ ruleIndex, reason: `Action no longer declared: ${missing.join(", ")}` });
    }
  });
  return markers;
}
