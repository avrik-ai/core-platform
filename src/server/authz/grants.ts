/**
 * Granting only what you hold (FR-021a, research R11) and never locking an org out (FR-027, research R18). Both are
 * real Cedar checks against the org's data, so they can't disagree with how requests are decided.
 */
import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { permissionSets, permissionSetVersions } from "../../db/schema/authz";
import type { RequestIdentity } from "../auth/identity";
import { builtinId } from "./builtins";
import { decide } from "./engine";
import type { AuthzInternals } from "./internals";
import { type LocatedResource, loadRequest, locationProblem, type PrincipalRef } from "./loader";
import type { ResourceWitness } from "./rule-kinds";
import { conditionWitnesses } from "./rule-kinds";
import { type PermissionCondition, type PermissionRule, ruleSchema } from "./rules";
import type { AuthzDefinition } from "./schema";
import { actionsInGroup, ancestorsOf } from "./schema";
import { type AuthzBundle, indexBundle, type OrgSnapshot } from "./snapshot";

/** An App id no assignment names, so only whole-org roles apply to resources "in" it. */
const ANY_APP = "00000000-0000-4000-8000-000000000000";
/** Someone other than the admin, for "created by me" witnesses. */
const SOMEONE_ELSE = "00000000-0000-4000-8000-0000000000ee";

export type Missing = { action: string; scope: string };

/**
 * A Deny rule the admin holds, and the Apps where it takes effect for them: null for anywhere in the org (a whole-org
 * assignment of a rule that isn't limited to Apps).
 */
export type HeldDeny = { rule: PermissionRule; apps: string[] | null };

type Combo = { attributes: Record<string, string>; tags: Record<string, string>; createdBy: string | null };
/** The most resources one grant is checked against (R11). A grant needing more is refused, never checked in part. */
const MAX_WITNESSES = 2_000;
/** A rule's conditions have more combinations of values than can be checked: the grant is refused, not sampled. */
class TooManyCombinations extends Error {}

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

/**
 * Merges a condition's witness into a combination, or null when they conflict (feature 012: through each condition's
 * rule kind). `creator` is who "created by the principal" names in the combination.
 */
function merge(combo: Combo, witness: ResourceWitness, creator: string): Combo | null {
  const attributes = { ...combo.attributes };
  for (const [name, value] of Object.entries(witness.attributes ?? {})) {
    if (attributes[name] !== undefined && attributes[name] !== value) return null;
    attributes[name] = value;
  }
  const tags = { ...combo.tags };
  for (const [key, value] of Object.entries(witness.tags ?? {})) {
    if (tags[key] !== undefined && tags[key] !== value) return null;
    tags[key] = value;
  }
  let createdBy = combo.createdBy;
  if (witness.createdByPrincipal) {
    if (createdBy !== null && createdBy !== creator) return null;
    createdBy = creator;
  }
  return { attributes, tags, createdBy };
}

/** The combinations of `start` that meet every condition, `creator` standing for "created by the principal". */
function combine(
  definition: AuthzDefinition,
  start: Combo,
  conditions: PermissionCondition[],
  creator: string,
): Combo[] {
  let combos = [start];
  for (const condition of conditions) {
    const options = conditionWitnesses(definition, condition);
    combos = combos
      .flatMap((combo) => options.map((witness) => merge(combo, witness, creator)))
      .filter((combo): combo is Combo => combo !== null);
    // Never cut short: the combinations left out would be granted without the admin holding them.
    if (combos.length > MAX_WITNESSES) throw new TooManyCombinations();
  }
  return combos;
}

/** Every combination of the values a rule's conditions require: one witness per combination. */
function witnessValues(definition: AuthzDefinition, rule: PermissionRule): Combo[] {
  return combine(definition, { attributes: {}, tags: {}, createdBy: null }, rule.conditions ?? [], SOMEONE_ELSE);
}

/**
 * The combinations of `combo` that also meet a Deny rule's conditions, so the Deny would apply to them. None when the
 * grant's own conditions exclude the Deny, for example a grant limited to environment "dev" and a Deny on "production".
 * `admin` is who "created by me" means in the Deny.
 */
function denyCombos(
  definition: AuthzDefinition,
  combo: Combo,
  conditions: PermissionRule["conditions"],
  admin: string,
): Combo[] {
  return combine(definition, combo, conditions ?? [], admin);
}

/** Whether a witness's values meet a condition: some resource value that satisfies it is among them. */
function meetsCondition(definition: AuthzDefinition, values: Combo, condition: PermissionCondition): boolean {
  return conditionWitnesses(definition, condition).some(
    (witness) =>
      Object.entries(witness.attributes ?? {}).every(([name, value]) => values.attributes[name] === value) &&
      Object.entries(witness.tags ?? {}).every(([key, value]) => values.tags[key] === value) &&
      (!witness.createdByPrincipal || values.createdBy === SOMEONE_ELSE),
  );
}

/**
 * The Deny rules the admin holds, through their own and their teams' role assignments. They decide where the admin
 * lacks access that an Allow alone would suggest (R11): `missingGrants` checks the grant against resources each one
 * matches, so a grant can't hand out what the admin is denied.
 */
export async function heldDenies(
  db: CorePlatformDatabase,
  snapshot: OrgSnapshot,
  admin: RequestIdentity,
): Promise<HeldDeny[]> {
  const { bundle, disabled } = snapshot;
  const principal = admin.principal;
  if (
    principal.type === "user"
      ? disabled.users.has(principal.userId)
      : disabled.serviceAccounts.has(principal.serviceAccountId)
  )
    return [];
  const teams =
    principal.type === "user"
      ? (snapshot.teamsByUser.get(principal.userId) ?? []).filter((team) => !disabled.teams.has(team))
      : [];
  const assignments = [
    ...(snapshot.assignmentsByHolder.get(
      principal.type === "user" ? `user:${principal.userId}` : `sa:${principal.serviceAccountId}`,
    ) ?? []),
    ...teams.flatMap((team) => snapshot.assignmentsByHolder.get(`team:${team}`) ?? []),
  ].filter((assignment) => assignment.app === null || !disabled.apps.has(assignment.app));

  const setsOf = new Map<string, (string | null)[]>();
  for (const assignment of assignments) {
    for (const set of bundle.roles[assignment.role] ?? []) {
      setsOf.set(set, [...(setsOf.get(set) ?? []), assignment.app]);
    }
  }
  if (setsOf.size === 0) return [];
  const rows = await db
    .select({ setId: permissionSetVersions.permissionSetId, rules: permissionSetVersions.rules })
    .from(permissionSets)
    .innerJoin(
      permissionSetVersions,
      and(
        eq(permissionSetVersions.permissionSetId, permissionSets.id),
        eq(permissionSetVersions.version, permissionSets.currentVersion),
      ),
    )
    .where(and(inArray(permissionSets.id, [...setsOf.keys()]), isNull(permissionSets.removedAt)));

  const denies: HeldDeny[] = [];
  for (const row of rows) {
    for (const raw of row.rules as unknown[]) {
      const rule = ruleSchema.parse(raw);
      if (rule.effect !== "deny") continue;
      for (const app of setsOf.get(row.setId) ?? []) {
        if (rule.scope.kind === "apps") {
          const apps = app === null ? rule.scope.appIds : rule.scope.appIds.filter((id) => id === app);
          if (apps.length > 0) denies.push({ rule, apps });
        } else denies.push({ rule, apps: app === null ? null : [app] });
      }
    }
  }
  return denies;
}

/**
 * Whether one of the grant's own Deny rules keeps the grantee from `action` on a witness, so the admin needn't hold
 * it: granting your own role, Deny rules included, gives nothing you're denied. "Created by me" in the grant means the
 * grantee, whom witnesses stand for as SOMEONE_ELSE.
 */
function grantDenies(
  definition: AuthzDefinition,
  rules: PermissionRule[],
  cedarType: string,
  action: string,
  witness: { app: string | null; id: string; values: Combo },
): boolean {
  return rules.some((rule) => {
    if (rule.effect !== "deny") return false;
    if (rule.module === "*") {
      // `except` names actions or groups, as Cedar's `action in [...]` reads it.
      const covering = new Set([action, ...ancestorsOf(definition, action)]);
      if ((rule.except ?? []).some((id) => covering.has(id))) return false;
    } else {
      const type = definition.modules.get(rule.module)?.resourceTypes.get(rule.resourceType);
      if (type?.cedarType !== cedarType || !concreteActions(definition, rule).includes(action)) return false;
    }
    if (rule.scope.kind === "apps" && (witness.app === null || !rule.scope.appIds.includes(witness.app))) return false;
    if (rule.scope.kind === "resources" && !rule.scope.resourceIds.includes(witness.id)) return false;
    return (rule.conditions ?? []).every((condition) => meetsCondition(definition, witness.values, condition));
  });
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
  denies: HeldDeny[] = [],
): Missing[] {
  const { definition } = internals;
  const principal: PrincipalRef =
    admin.principal.type === "user"
      ? { type: "user", id: admin.principal.userId }
      : { type: "service_account", id: admin.principal.serviceAccountId };
  const live = (app: string) => snapshot.apps.has(app) && !snapshot.disabled.apps.has(app);
  const evaluated = withApps(snapshot, [ANY_APP]);
  const missing = new Map<string, Missing>();
  const scopeLabel = (app: string | null) => (app === null ? "whole org" : (snapshot.bundle.labels.apps[app] ?? app));

  // Refused rather than checked in part: too many combinations to prove the admin holds them all.
  const tooMany = (location: string | null) =>
    missing.set(`combinations@${location}`, {
      action: "every combination of these rules' conditions (narrow the conditions or scope)",
      scope: scopeLabel(location),
    });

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
        const actions = concreteActions(definition, rule);
        const app = type.cedarType === "platform::Org" ? null : (location ?? ANY_APP);
        const idsIn = (inApp: string | null, denyIds?: string[]) => {
          if (rule.scope.kind === "resources") return rule.scope.resourceIds;
          if (type.cedarType === "platform::App") return [inApp as string];
          return denyIds ?? ["witness"];
        };
        // Resources the grant reaches: one per combination of its conditions' values.
        const witnesses = new Map<string, { app: string | null; id: string; values: Combo }>();
        const add = (witnessApp: string | null, id: string, values: Combo) =>
          witnesses.set(JSON.stringify([witnessApp, id, values]), { app: witnessApp, id, values });
        let combos: Combo[];
        try {
          combos = witnessValues(definition, rule);
        } catch (error) {
          if (!(error instanceof TooManyCombinations)) throw error;
          tooMany(location);
          continue;
        }
        let denyTooMany = false;
        for (const values of combos) for (const id of idsIn(app)) add(app, id, values);
        // And the ones among them each of the admin's Deny rules reaches, which an Allow alone doesn't show (R11).
        for (const { rule: deny, apps } of denies) {
          const sameType =
            deny.module === "*" || (deny.module === rule.module && deny.resourceType === rule.resourceType);
          if (!sameType) continue;
          if (deny.module !== "*" && deny.actions !== "all") {
            const denied = new Set(concreteActions(definition, deny));
            if (!actions.some((action) => denied.has(action))) continue;
          }
          let denyApps: (string | null)[];
          if (type.cedarType === "platform::Org") denyApps = apps === null ? [null] : [];
          else if (location !== null) denyApps = apps === null || apps.includes(location) ? [location] : [];
          else denyApps = apps === null ? [ANY_APP] : apps.filter(live);
          const denyIds = deny.scope.kind === "resources" ? deny.scope.resourceIds : undefined;
          // A Deny on particular Apps, as resources: each one the grant reaches is its own witness.
          const denyAppIds =
            type.cedarType === "platform::App" && denyIds && rule.scope.kind !== "resources"
              ? denyIds.filter((id) => live(id) && (location === null || id === location))
              : null;
          try {
            for (const combo of combos) {
              for (const values of denyCombos(definition, combo, deny.conditions, principal.id)) {
                if (denyAppIds) for (const id of denyAppIds) add(id, id, values);
                else for (const denyApp of denyApps) for (const id of idsIn(denyApp, denyIds)) add(denyApp, id, values);
              }
            }
          } catch (error) {
            if (!(error instanceof TooManyCombinations)) throw error;
            denyTooMany = true;
          }
          if (denyTooMany || witnesses.size > MAX_WITNESSES) break;
        }
        if (denyTooMany || witnesses.size > MAX_WITNESSES) {
          tooMany(location);
          continue;
        }
        for (const witness of witnesses.values()) {
          const { app: witnessApp, id, values } = witness;
          const resource: LocatedResource = {
            cedarType: type.cedarType,
            id: type.cedarType === "platform::Org" ? snapshot.bundle.org : id,
            appId: witnessApp,
            attributes: values.attributes,
            tags: values.tags,
            createdBy: values.createdBy,
          };
          for (const action of actions) {
            const key = `${action}@${location}`;
            if (missing.has(key) || grantDenies(definition, rules, type.cedarType, action, witness)) continue;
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
