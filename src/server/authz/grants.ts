/**
 * Granting only what you hold (FR-021a, research R11) and never locking an org out (FR-027, research R18). Both are
 * real Cedar checks against the org's data, so they can't disagree with how requests are decided.
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { RequestIdentity } from "../auth/identity";
import { builtinId } from "./builtins";
import { decide } from "./engine";
import type { AuthzInternals } from "./internals";
import { type LocatedResource, loadRequest, locationProblem, type PrincipalRef } from "./loader";
import type { PermissionRule } from "./rules";
import type { AuthzDefinition } from "./schema";
import { actionsInGroup } from "./schema";
import { type AuthzBundle, indexBundle, type OrgSnapshot } from "./snapshot";

/** An App id no assignment names, so only whole-org roles apply to resources "in" it. */
const ANY_APP = "00000000-0000-4000-8000-000000000000";
/** Someone other than the admin, for "created by me" witnesses. */
const SOMEONE_ELSE = "00000000-0000-4000-8000-0000000000ee";

export type Missing = { action: string; scope: string };

/** Serializes authorization changes in one org, so two changes can't each leave the last owner (R18). */
export async function lockOrg(tx: CorePlatformDatabase, orgId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`core_platform:authz:${orgId}`}))`);
}

function concreteActions(definition: AuthzDefinition, rule: PermissionRule): string[] {
  const type = definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
  if (!type) return [];
  const ofType = (id: string) => definition.actions.get(id)?.resourceTypes.includes(type.name) === true;
  if (rule.actions === "all")
    return [...definition.actions.values()].filter((a) => a.module === rule.module && ofType(a.id)).map((a) => a.id);
  return [
    ...new Set(rule.actions.flatMap((id) => (definition.groups.has(id) ? actionsInGroup(definition, id) : [id]))),
  ].filter(ofType);
}

/** Every combination of the values a rule's conditions require: one witness per combination. */
function witnessValues(rule: PermissionRule) {
  let combos: { attributes: Record<string, string>; tags: Record<string, string>; createdBy: string | null }[] = [
    { attributes: {}, tags: {}, createdBy: null },
  ];
  for (const condition of rule.conditions ?? []) {
    if (condition.kind === "createdByMe") {
      combos = combos.map((combo) => ({ ...combo, createdBy: SOMEONE_ELSE }));
      continue;
    }
    const next: typeof combos = [];
    for (const combo of combos) {
      for (const value of condition.values) {
        if (condition.kind === "attribute")
          next.push({ ...combo, attributes: { ...combo.attributes, [condition.name]: value } });
        else next.push({ ...combo, tags: { ...combo.tags, [condition.key]: value } });
      }
    }
    combos = next.slice(0, 64);
  }
  return combos;
}

function withApps(snapshot: OrgSnapshot, extra: string[]): OrgSnapshot {
  return { ...snapshot, apps: new Set([...snapshot.apps, ...extra]) };
}

/**
 * The actions and scopes the admin would grant but doesn't hold (R11). `scopes` are where the rules will apply: an
 * App id, or null for the whole org. Callers skip this when the admin is allowed platform:role:grant-any.
 */
export function missingGrants(
  internals: AuthzInternals,
  snapshot: OrgSnapshot,
  admin: RequestIdentity,
  grants: { rules: PermissionRule[]; scope: string | null }[],
): Missing[] {
  const { definition } = internals;
  const principal: PrincipalRef =
    admin.principal.type === "user"
      ? { type: "user", id: admin.principal.userId }
      : { type: "service_account", id: admin.principal.serviceAccountId };
  const evaluated = withApps(snapshot, [ANY_APP]);
  const missing = new Map<string, Missing>();
  const scopeLabel = (app: string | null) => (app === null ? "whole org" : (snapshot.bundle.labels.apps[app] ?? app));

  for (const { rules, scope } of grants) {
    for (const rule of rules) {
      if (rule.effect !== "allow") continue;
      if (rule.module === "*") {
        missing.set(`everything@${scope}`, { action: "everything in the org", scope: scopeLabel(scope) });
        continue;
      }
      const type = definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
      if (!type) continue;
      // Where the rule will take effect, as resources the admin must be allowed to act on.
      let locations: (string | null)[];
      if (rule.scope.kind === "apps") {
        locations = scope === null ? rule.scope.appIds : rule.scope.appIds.includes(scope) ? [scope] : [];
      } else locations = [scope];
      for (const location of locations) {
        // A rule on the Org itself takes effect only where the role is assigned for the whole org: assigned for one
        // App, it grants nothing on the Org, so there's nothing to hold (feature 008: App Admins assigning App Admin).
        if (type.cedarType === "platform::Org" && location !== null) continue;
        const app = type.cedarType === "platform::Org" ? null : (location ?? ANY_APP);
        const ids =
          rule.scope.kind === "resources"
            ? rule.scope.resourceIds
            : [type.cedarType === "platform::App" ? (app as string) : "witness"];
        for (const values of witnessValues(rule)) {
          for (const id of ids) {
            const resource: LocatedResource = {
              cedarType: type.cedarType,
              id: type.cedarType === "platform::Org" ? snapshot.bundle.org : id,
              appId: app,
              attributes: values.attributes,
              tags: values.tags,
              createdBy: values.createdBy,
            };
            for (const action of concreteActions(definition, rule)) {
              const key = `${action}@${location}`;
              if (missing.has(key)) continue;
              const input = { principal, credentialAppId: admin.appId, requestAppId: null, action, resource };
              let allowed = false;
              if (!locationProblem(evaluated, input)) {
                const loaded = loadRequest(evaluated, input, { includeGuardrails: false });
                const result = decide(loaded.sliceKey, loaded.policies, loaded.request);
                allowed = result.allowed && result.errors.length === 0;
              }
              if (!allowed)
                missing.set(key, {
                  action: definition.actions.get(action)?.label ?? action,
                  scope: scopeLabel(location),
                });
            }
          }
        }
      }
    }
  }
  return [...missing.values()];
}

export const ORG_OWNER_ROLE = () => builtinId("role", "platform:org-owner");
const MANAGE_ACCESS = ["platform:role:assign", "platform:role:manage", "platform:policy:manage"];

/**
 * Why a change would lock the org out (R18), or null. `after` is the org's bundle as it would be after the change.
 */
export function lockoutProblem(after: AuthzBundle): string | null {
  const snapshot = indexBundle(after);
  const owner = ORG_OWNER_ROLE();
  const owners = after.assignments.filter(
    (a) => a.role === owner && a.user && a.app === null && !snapshot.disabled.users.has(a.user),
  );
  if (owners.length === 0) return "This would leave the org with no Org Owner. Assign another Org Owner first.";

  // Who could still manage access: members with a whole-org role, directly or through a team.
  const candidates = new Set<string>();
  for (const assignment of after.assignments) {
    if (assignment.app !== null) continue;
    if (assignment.user) candidates.add(assignment.user);
    if (assignment.team && !snapshot.disabled.teams.has(assignment.team))
      for (const user of after.teams[assignment.team] ?? []) candidates.add(user);
  }
  for (const user of [...candidates].slice(0, 500)) {
    if (snapshot.disabled.users.has(user)) continue;
    const allowed = MANAGE_ACCESS.every((action) => {
      const input = {
        principal: { type: "user" as const, id: user },
        credentialAppId: null,
        requestAppId: null,
        action,
        resource: { cedarType: "platform::Org", id: after.org, appId: null, attributes: {}, tags: {}, createdBy: null },
      };
      const loaded = loadRequest(snapshot, input);
      const result = decide(loaded.sliceKey, loaded.policies, loaded.request);
      return result.allowed && result.errors.length === 0;
    });
    if (allowed) return null;
  }
  return "This would leave no one in the org able to manage roles and permissions.";
}
