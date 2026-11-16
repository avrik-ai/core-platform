/**
 * Rule kinds (feature 012, research R7, contracts/extensions.md › Rule kinds): the kinds of condition a permission rule
 * can carry. core-platform ships none; extensions register them. A kind gives everything the builder, the compiler,
 * the summaries, the escalation check and the effective-permissions view need.
 *
 * - **Narrowing only** (FR-020): a kind's expression is joined into its rule's `when { … }` with `&&`, and must be a
 *   contained expression: balanced brackets and no `;` outside string literals, so it can't end the policy or start
 *   another. Saving then validates the policy strictly against the schema, as before.
 * - **Failing closed** (FR-022): a stored rule whose condition kind, action or resource type isn't available is left
 *   out when it's an Allow, and applies without its conditions when it's a Deny. loadBundle does this for the console
 *   and the backends alike, so the Go and Python SDKs need no change.
 */
import "server-only";

import type { ResourceWitness, RuleKind } from "../extensions/types";
import { CompileError } from "./compiler-error";
import { type PermissionCondition, type PermissionRule, ruleSchema } from "./rules";
import type { AuthzDefinition, DefinedResourceType } from "./schema";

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

/** Plain words for a condition, such as "Environment is Production". */
export function conditionWords(
  definition: AuthzDefinition,
  condition: PermissionCondition,
  type: DefinedResourceType | undefined,
): string {
  const kind = kindOf(definition, condition);
  if (!kind || !type) return UNAVAILABLE_CONDITION;
  const parsed = kind.schema.safeParse(condition);
  if (!parsed.success) return UNAVAILABLE_CONDITION;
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

/** Whether a stored rule can be used as it is: its schema, resource type, actions and condition kinds all exist. */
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
  return rule.conditions.every((condition) => definition.ruleKinds.has(condition.kind));
}

/** A stored rule's conditions, or none when it isn't valid. */
export function storedRule(stored: unknown): PermissionRule | null {
  const parsed = ruleSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}
