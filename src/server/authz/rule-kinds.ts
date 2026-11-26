/**
 * Rule kinds: the kinds of condition a permission rule can carry. core-platform has three, built in (./conditions):
 * an attribute is one of some values, a tag is one of some values, and only resources the person created. A kind gives
 * everything the builder, the compiler, the summaries, the escalation check and the effective-permissions view need.
 *
 * - **Narrowing only**: a kind's expression is joined into its rule's `when { … }` with `&&`, and must be a contained
 *   expression: balanced brackets and no `;` outside string literals, so it can't end the policy or start another.
 *   Saving then validates the policy strictly against the schema, as before.
 * - **Failing closed**: a stored rule whose condition kind, action or resource type isn't available is left out when
 *   it's an Allow, and applies without its conditions when it's a Deny. loadBundle does this for the console and the
 *   backends alike, so the Go and Python SDKs need no change.
 */
import "server-only";

import type { ZodType } from "zod";

import { CompileError } from "./compiler-error";
import { type PermissionCondition, type PermissionRule, ruleSchema } from "./rules";
import type { AuthzDefinition, DefinedResourceType } from "./schema";

export type RuleKindField = {
  name: string;
  label: string;
  /** "attribute": one of the type's declared attributes; "tagKey": a tag key; "values": a list; "none": no input. */
  type: "attribute" | "tagKey" | "values" | "none";
};

/** A resource value that satisfies a condition: for escalation checks and effective permissions. */
export type ResourceWitness = {
  attributes?: Record<string, string>;
  tags?: Record<string, string>;
  /** The principal created it. */
  createdByPrincipal?: boolean;
};

export type RuleCondition = { kind: string; [field: string]: unknown };

/** A kind of condition on permission rules. core-platform has three, built in (./conditions). */
export type RuleKind<C extends RuleCondition = RuleCondition> = {
  /** `^[a-z][a-zA-Z0-9-]{0,62}$`, unique. */
  kind: string;
  label: string;
  fields: RuleKindField[];
  schema: ZodType<C>;
  /** Problems with a condition on a resource type, such as an undeclared attribute. */
  problems: (condition: C, type: DefinedResourceType) => string[];
  /** A Cedar boolean expression. Core joins it into the rule's `when { … }` with `&&`. */
  compile: (condition: C, context: { type: DefinedResourceType }) => string;
  /** Plain words, such as "where Environment is Production". */
  summary: (
    condition: C,
    labels: {
      type: DefinedResourceType;
      /** An attribute's label, such as "Environment". */
      attribute: (name: string) => string;
      /** A declared value's label, such as "Production", or the value itself. */
      value: (attribute: string, value: string) => string;
    },
  ) => string;
  /** Whether a Deny with `deny` applies wherever an Allow with `allow` does. */
  covers: (deny: C, allow: C) => boolean;
  /** Resource values that satisfy the condition. */
  witnesses: (condition: C) => ResourceWitness[];
};

/** The words for a condition whose kind isn't installed. */
export const UNAVAILABLE_CONDITION = "an unavailable condition";

export function kindOf(definition: AuthzDefinition, condition: PermissionCondition): RuleKind | null {
  return definition.ruleKinds.get(condition.kind) ?? null;
}

/** Whether `expression` stays inside the `when { … }` it's joined into. */
export function isContainedExpression(expression: string): boolean {
  const closing: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  let inString = false;
  for (let index = 0; index < expression.length; index++) {
    const char = expression[index] as string;
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === ";") return false;
    else if (char in closing) stack.push(closing[char] as string);
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.pop() !== char) return false;
    }
  }
  return !inString && stack.length === 0 && expression.trim().length > 0;
}

/** The Cedar clause for one condition. Throws CompileError when it can't be compiled. */
export function compileCondition(
  definition: AuthzDefinition,
  condition: PermissionCondition,
  type: DefinedResourceType | null,
): string {
  const kind = kindOf(definition, condition);
  if (!kind) throw new CompileError(`${condition.kind} isn't an available condition`);
  if (!type) throw new CompileError("conditions need a resource type");
  const parsed = kind.schema.safeParse(condition);
  if (!parsed.success) throw new CompileError(`the ${kind.label} condition isn't valid`);
  const problems = kind.problems(parsed.data, type);
  if (problems.length > 0) throw new CompileError(problems[0] as string);
  const expression = kind.compile(parsed.data, { type });
  if (!isContainedExpression(expression)) {
    throw new CompileError(`the ${kind.label} condition compiled to something that isn't a single expression`);
  }
  return `(${expression})`;
}

/** Problems with a condition, for the builder (summaries.ts problemsFor). */
export function conditionProblems(
  definition: AuthzDefinition,
  condition: PermissionCondition,
  type: DefinedResourceType,
): string[] {
  const kind = kindOf(definition, condition);
  if (!kind) return [`${condition.kind} isn't an available condition`];
  const parsed = kind.schema.safeParse(condition);
  if (!parsed.success) return [`the ${kind.label} condition isn't valid`];
  return kind.problems(parsed.data, type);
}

/**
 * Plain words for a condition, such as "Environment is Production". One that no longer fits its type reads as an
 * unavailable condition, with the reason, since it fails closed (ruleAvailable).
 */
export function conditionWords(
  definition: AuthzDefinition,
  condition: PermissionCondition,
  type: DefinedResourceType | undefined,
): string {
  const kind = kindOf(definition, condition);
  if (!kind || !type) return UNAVAILABLE_CONDITION;
  const parsed = kind.schema.safeParse(condition);
  if (!parsed.success) return UNAVAILABLE_CONDITION;
  const problems = kind.problems(parsed.data, type);
  if (problems.length > 0) return `${UNAVAILABLE_CONDITION} (${problems[0]})`;
  return kind.summary(parsed.data, {
    type,
    attribute: (name) => type.attributes[name]?.label ?? name,
    value: (attribute, value) =>
      type.attributes[attribute]?.values?.find((option) => option.value === value)?.label ?? value,
  });
}

/** Whether a Deny condition applies wherever an Allow condition does. Unknown kinds never cover. */
export function conditionCovers(
  definition: AuthzDefinition,
  deny: PermissionCondition,
  allow: PermissionCondition,
): boolean {
  if (deny.kind !== allow.kind) return false;
  const kind = kindOf(definition, deny);
  if (!kind) return false;
  const a = kind.schema.safeParse(deny);
  const b = kind.schema.safeParse(allow);
  return a.success && b.success && kind.covers(a.data, b.data);
}

/** Resource values that satisfy a condition. An unknown kind has none. */
export function conditionWitnesses(definition: AuthzDefinition, condition: PermissionCondition): ResourceWitness[] {
  const kind = kindOf(definition, condition);
  if (!kind) return [];
  const parsed = kind.schema.safeParse(condition);
  return parsed.success ? kind.witnesses(parsed.data) : [];
}

/**
 * Whether a stored rule can be used as it is: its schema, resource type and actions exist, and every condition is of a
 * known kind and still fits the resource type (an attribute or value the module stopped declaring, or tags turned off,
 * makes it unavailable, so it fails closed).
 */
export function ruleAvailable(definition: AuthzDefinition, stored: unknown): boolean {
  const parsed = ruleSchema.safeParse(stored);
  if (!parsed.success) return false;
  const rule = parsed.data;
  if (rule.module !== "*") {
    if (!definition.modules.get(rule.module)?.resourceTypes.has(rule.resourceType)) return false;
    if (
      rule.actions !== "all" &&
      rule.actions.some((id) => !definition.actions.has(id) && !definition.groups.has(id))
    ) {
      return false;
    }
  }
  if (rule.conditions.length === 0) return true;
  const type = definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
  if (!type) return false;
  return rule.conditions.every((condition) => {
    const kind = kindOf(definition, condition);
    if (!kind) return false;
    const parsed = kind.schema.safeParse(condition);
    return parsed.success && kind.problems(parsed.data, type).length === 0;
  });
}

/** A stored rule's conditions, or none when it isn't valid. */
export function storedRule(stored: unknown): PermissionRule | null {
  const parsed = ruleSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}
