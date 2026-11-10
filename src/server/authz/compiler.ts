/**
 * The permission set compiler (research R5): each rule becomes one Cedar policy, in a fixed subset of Cedar that
 * cedar-wasm, cedar-go and cedarpy all evaluate the same way. Policies are Cedar text only, never Cedar JSON.
 */
import "server-only";

import type { GuardrailSettings, PermissionRule } from "./rules";
import { type AuthzDefinition, type DefinedResourceType, typeGroupId } from "./schema";

/** A Cedar string literal. Values never hold control characters (rules.ts), but escape them anyway. */
export function cedarString(value: string): string {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`;
    else out += char;
  }
  return `${out}"`;
}

export function entity(type: string, id: string): string {
  return `${type}::${cedarString(id)}`;
}

export const action = (id: string) => entity("platform::Action", id);

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompileError";
  }
}

export type CompileTarget =
  | { kind: "role"; setId: string }
  | { kind: "guardrail"; setId: string; orgId: string; guardrail: GuardrailSettings };

function resourceTypeOf(definition: AuthzDefinition, rule: PermissionRule): DefinedResourceType | null {
  if (rule.module === "*") return null;
  const type = definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
  if (!type) throw new CompileError(`unknown resource type ${rule.module}/${rule.resourceType}`);
  return type;
}

function actionClause(definition: AuthzDefinition, rule: PermissionRule, type: DefinedResourceType | null): string {
  if (!type) return "action";
  if (rule.actions === "all") return `action in ${action(typeGroupId(type.module, type.name))}`;
  for (const id of rule.actions) {
    if (!definition.actions.has(id) && !definition.groups.has(id)) throw new CompileError(`unknown action ${id}`);
  }
  if (rule.actions.length === 1) return `action in ${action(rule.actions[0] as string)}`;
  return `action in [${rule.actions.map(action).join(", ")}]`;
}

function conditionClauses(rule: PermissionRule, type: DefinedResourceType | null): string[] {
  const clauses: string[] = [];
  for (const condition of rule.conditions) {
    if (condition.kind === "attribute") {
      if (!type || !(condition.name in type.attributes)) throw new CompileError(`unknown attribute ${condition.name}`);
      const values = condition.values.map(cedarString);
      const test =
        values.length === 1
          ? `resource.${condition.name} == ${values[0]}`
          : `[${values.join(", ")}].contains(resource.${condition.name})`;
      clauses.push(`resource has ${condition.name} && ${test}`);
    } else if (condition.kind === "tag") {
      if (!type?.tags) throw new CompileError("this resource type has no tags");
      const key = cedarString(condition.key);
      const values = condition.values.map(cedarString);
      const test =
        values.length === 1
          ? `resource.getTag(${key}) == ${values[0]}`
          : `[${values.join(", ")}].contains(resource.getTag(${key}))`;
      clauses.push(`resource.hasTag(${key}) && ${test}`);
    } else {
      if (!type || type.module === "platform") throw new CompileError("this resource type has no creator");
      clauses.push("resource has createdBy && resource.createdBy == principal");
    }
  }
  return clauses;
}

function scopeClause(rule: PermissionRule, type: DefinedResourceType | null): string | null {
  if (rule.scope.kind === "assigned") return null;
  if (rule.scope.kind === "apps") {
    const parts = rule.scope.appIds.map((id) => `resource in ${entity("platform::App", id)}`);
    return parts.length === 1 ? (parts[0] as string) : `(${parts.join(" || ")})`;
  }
  if (!type) throw new CompileError("chosen resources need a resource type");
  const parts = rule.scope.resourceIds.map((id) => `resource == ${entity(type.cedarType, id)}`);
  return parts.length === 1 ? (parts[0] as string) : `(${parts.join(" || ")})`;
}

/** The Cedar text for one rule. Throws CompileError for anything the definition doesn't contain. */
export function compileRule(definition: AuthzDefinition, rule: PermissionRule, target: CompileTarget): string {
  const type = resourceTypeOf(definition, rule);
  const effect = rule.effect === "allow" ? "permit" : "forbid";
  if (target.kind === "guardrail" && rule.effect !== "deny") throw new CompileError("guardrails hold only Deny rules");
  const principal =
    target.kind === "role" ? `principal in ${entity("platform::PermissionSet", target.setId)}` : "principal";
  const resource = type ? `resource is ${type.cedarType}` : "resource";
  const when: string[] = [];
  if (target.kind === "guardrail") {
    const apps = target.guardrail.apps;
    if (apps === "all") when.push(`resource in ${entity("platform::Org", target.orgId)}`);
    else {
      const parts = apps.map((id) => `resource in ${entity("platform::App", id)}`);
      when.push(parts.length === 1 ? (parts[0] as string) : `(${parts.join(" || ")})`);
    }
  }
  const scope = scopeClause(rule, type);
  if (scope) when.push(scope);
  when.push(...conditionClauses(rule, type));

  const unless: string[] = [];
  if (rule.except && rule.except.length > 0) {
    if (rule.module !== "*") throw new CompileError("only built-in rules can exclude actions");
    unless.push(`action in [${rule.except.map(action).join(", ")}]`);
  }
  if (target.kind === "guardrail") {
    for (const roleId of target.guardrail.exemptRoleIds)
      unless.push(`principal in ${entity("platform::Role", roleId)}`);
  }

  let text = `${effect} (\n  ${principal},\n  ${actionClause(definition, rule, type)},\n  ${resource}\n)`;
  if (when.length > 0) text += `\nwhen { ${when.join(" && ")} }`;
  if (unless.length > 0) text += `\nunless { ${unless.join(" || ")} }`;
  return `${text};`;
}

/** The two system policies (research R12), which every check includes. */
export const SYSTEM_POLICY_TEXT = {
  "org-boundary": "forbid (principal, action, resource)\nunless { resource in context.org };",
  "app-limit":
    "forbid (principal, action, resource)\nwhen { context has credentialApp && !(resource in context.credentialApp) };",
} as const;

export type SystemPolicyKey = keyof typeof SYSTEM_POLICY_TEXT;
