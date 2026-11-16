/**
 * The simulator and effective permissions (FR-029 to FR-031, research R17). Both use the same check as real requests,
 * so they can't disagree with them, and both describe decisions by role, permission set and rule names, never Cedar.
 */
import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { permissionSets, permissionSetVersions } from "../../db/schema/authz";
import { CorePlatformAdminError } from "../auth/admin";
import type { RequestIdentity } from "../auth/identity";
import { type Access, accessContext, actorOf, ensureReady, locate, reasonsFor, snapshotFor } from "./access";
import { actorFor, notFound, orgOf, type PrincipalRef, requireAllowed } from "./admin";
import { recordDecisions } from "./audit";
import type { ResourceRef } from "./declarations";
import { decide } from "./engine";
import {
  type Holding,
  type PrincipalRef as LoaderPrincipal,
  type LocatedResource,
  loadRequest,
  locationProblem,
  moduleProblem,
} from "./loader";
import { conditionWitnesses } from "./rule-kinds";
import { type PermissionRule, ruleSchema } from "./rules";
import { actionsInGroup } from "./schema";
import type { OrgSnapshot } from "./snapshot";
import { summarizeRule } from "./summaries";

/** A stand-in member of exactly one team, so a team can be simulated without being a principal (R17). */
const TEAM_MEMBER = "00000000-0000-4000-8000-0000000000aa";
const ANY_APP = "00000000-0000-4000-8000-000000000000";

export type Explanation = {
  decision: "allow" | "deny";
  reasons: {
    kind: "rule" | "guardrail" | "system";
    role?: string;
    permissionSet?: string;
    rule?: string;
    via?: string;
  }[];
};

export type EffectivePermissions = {
  modules: {
    id: string;
    label: string;
    actions: { action: string; label: string; state: "allowed" | "some" | "denied"; limits?: string[] }[];
  }[];
};

/** The snapshot and loader principal for a principal of the org, or null when it isn't one. */
/** The license gate's reasons, as the simulator shows them (feature 009). */
const LICENSE_REASONS: Record<string, string> = {
  "module-not-entitled": "The org's license doesn't include this module, or it has ended",
  "module-read-only": "The module is read-only until the license is renewed",
  "module-no-seat": "This person doesn't have a seat for the module",
  "module-over-limit": "The module is over its App limit in this App",
};

function simulated(
  snapshot: OrgSnapshot,
  principal: PrincipalRef,
): { snapshot: OrgSnapshot; principal: LoaderPrincipal } | null {
  if (principal.type === "team") {
    if (!(principal.id in snapshot.bundle.teams)) return null;
    const teamsByUser = new Map(snapshot.teamsByUser);
    teamsByUser.set(TEAM_MEMBER, [principal.id]);
    return { snapshot: { ...snapshot, teamsByUser }, principal: { type: "user", id: TEAM_MEMBER } };
  }
  return {
    snapshot,
    principal:
      principal.type === "user" ? { type: "user", id: principal.id } : { type: "service_account", id: principal.id },
  };
}

function holdingText(snapshot: OrgSnapshot, holding: Holding | undefined): string | undefined {
  if (!holding) return undefined;
  const { labels } = snapshot.bundle;
  const how =
    holding.via.kind === "team" ? `via team ${labels.teams[holding.via.teamId] ?? holding.via.teamId}` : "directly";
  const where = holding.appId ? `for App ${labels.apps[holding.appId] ?? holding.appId}` : "for the whole org";
  return `${how}, ${where}`;
}

async function principalInOrg(
  snapshot: OrgSnapshot,
  db: CorePlatformDatabase,
  orgId: string,
  principal: PrincipalRef,
): Promise<boolean> {
  if (principal.type === "team")
    return principal.id in snapshot.bundle.teams && !snapshot.disabled.teams.has(principal.id);
  const { orgMembers } = await import("../../db/schema/identity");
  const { serviceAccounts } = await import("../../db/schema/access");
  if (principal.type === "user") {
    const [row] = await db
      .select({ id: orgMembers.id })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, principal.id)));
    return Boolean(row);
  }
  const [row] = await db
    .select({ id: serviceAccounts.id })
    .from(serviceAccounts)
    .where(
      and(eq(serviceAccounts.orgId, orgId), eq(serviceAccounts.id, principal.id), isNull(serviceAccounts.removedAt)),
    );
  return Boolean(row);
}

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);

/** Simulates a principal, an action and a resource (FR-029). Audited, attributed to the admin. */
export async function simulate(
  access: Access,
  input: { principal: PrincipalRef; action: string; resource: ResourceRef },
): Promise<Explanation> {
  const actor = actorFor(access);
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:read");
  const { internals } = accessContext(access);
  await ensureReady(internals);
  if (!isUuid(input.principal?.id) || !internals.definition.actions.has(input.action)) throw notFound();
  const snapshot = await snapshotFor(internals, orgId);
  if (!(await principalInOrg(snapshot, internals.db, orgId, input.principal))) throw notFound();

  let resource = input.resource;
  const type = internals.definition.resourceTypesByCedar.get(resource.type);
  const module = type ? internals.definition.modules.get(type.module) : undefined;
  const ref = resource as { id?: string; attributes?: Record<string, string> };
  if (module?.declaration.describeResource && ref.id && !ref.attributes) {
    const described = await module.declaration.describeResource({ orgId, type: resource.type, id: ref.id });
    if (!described) throw new CorePlatformAdminError("not-found", "That resource wasn't found.");
    resource = described;
  }
  const located = locate(internals, orgId, resource);
  const target = simulated(snapshot, input.principal);
  if (!located || !target) throw notFound();
  let allowed = false;
  let policies: string[] = [];
  let holdings: Holding[] = [];
  const loadInput = {
    principal: target.principal,
    credentialAppId: null,
    requestAppId: null,
    action: input.action,
    resource: located,
  };
  const gate =
    locationProblem(target.snapshot, loadInput) ??
    moduleProblem(target.snapshot, input.action, located.appId, target.principal);
  if (!gate) {
    const loaded = loadRequest(target.snapshot, loadInput);
    const result = decide(loaded.sliceKey, loaded.policies, loaded.request);
    allowed = result.allowed && result.errors.length === 0;
    policies = result.policies;
    holdings = loaded.holdings;
  }
  const reasons = reasonsFor(snapshot, policies, holdings).map((reason) => {
    const label = snapshot.bundle.labels.policies[reason.policy];
    const holding = label?.permissionSetId
      ? holdings.find((h) => (snapshot.bundle.roles[h.roleId] ?? []).includes(label.permissionSetId as string))
      : undefined;
    const via = holdingText(snapshot, holding);
    return {
      kind: reason.kind,
      ...(reason.role ? { role: reason.role } : {}),
      ...(reason.permissionSet ? { permissionSet: reason.permissionSet } : {}),
      ...(reason.rule ? { rule: reason.rule } : {}),
      ...(via ? { via } : {}),
    };
  });
  // Feature 009: the simulator names the license gate's reason (research R7).
  const licenseReason = gate ? LICENSE_REASONS[gate] : undefined;
  if (licenseReason) reasons.push({ kind: "system", rule: licenseReason });
  await recordDecisions(internals.db, [
    {
      orgId,
      appId: located.appId,
      actor: actorOf(access.identity),
      source: accessContext(access).source,
      action: input.action,
      resourceType: located.cedarType,
      resourceId: located.id,
      allowed,
      policies,
      reasons: reasonsFor(snapshot, policies, holdings),
      details: { simulated: true, principal: input.principal, ...(gate ? { error: gate } : {}) },
    },
  ]);
  return { decision: allowed ? "allow" : "deny", reasons };
}

async function heldRules(
  db: CorePlatformDatabase,
  snapshot: OrgSnapshot,
  roleIds: string[],
): Promise<Map<string, PermissionRule[]>> {
  const setIds = [...new Set(roleIds.flatMap((role) => snapshot.bundle.roles[role] ?? []))];
  if (setIds.length === 0) return new Map();
  const rows = await db
    .select({ id: permissionSets.id, rules: permissionSetVersions.rules })
    .from(permissionSets)
    .innerJoin(
      permissionSetVersions,
      and(
        eq(permissionSetVersions.permissionSetId, permissionSets.id),
        eq(permissionSetVersions.version, permissionSets.currentVersion),
      ),
    )
    .where(and(inArray(permissionSets.id, setIds), isNull(permissionSets.removedAt)));
  return new Map(rows.map((row) => [row.id, (row.rules as unknown[]).map((rule) => ruleSchema.parse(rule))]));
}

/** Effective permissions of a user, team or service account, for the org or one App (FR-030). One batch audit record. */
export async function effectivePermissions(
  access: Access,
  input: { principal: PrincipalRef; appId: string | null; module?: string },
): Promise<EffectivePermissions> {
  await requireAllowed(actorFor(access), "platform:policy:read");
  return effectiveFor(access, input);
}

/**
 * The caller's own effective permissions, for Settings › My access (feature 005, FR-026). A person's own records need
 * no Cedar check (constitution Principle II v1.4.0); anyone else's go through effectivePermissions.
 */
export async function ownEffectivePermissions(
  access: Access,
  input: { appId: string | null; module?: string },
): Promise<EffectivePermissions> {
  const principal: PrincipalRef =
    access.identity.principal.type === "user"
      ? { type: "user", id: access.identity.principal.userId }
      : { type: "service_account", id: access.identity.principal.serviceAccountId };
  return effectiveFor(access, { ...input, principal });
}

async function effectiveFor(
  access: Access,
  input: { principal: PrincipalRef; appId: string | null; module?: string },
): Promise<EffectivePermissions> {
  const actor = actorFor(access);
  const orgId = orgOf(actor);
  const { internals } = accessContext(access);
  const { definition } = internals;
  await ensureReady(internals);
  if (!isUuid(input.principal?.id) || (input.appId !== null && !isUuid(input.appId))) throw notFound();
  const snapshot = await snapshotFor(internals, orgId);
  if (!(await principalInOrg(snapshot, internals.db, orgId, input.principal))) throw notFound();
  if (input.appId && (!snapshot.apps.has(input.appId) || snapshot.disabled.apps.has(input.appId))) throw notFound();
  const target = simulated({ ...snapshot, apps: new Set([...snapshot.apps, ANY_APP]) }, input.principal);
  if (!target) throw notFound();

  // Every role the principal holds anywhere, for "allowed on some" witnesses.
  const anywhere = new Map<string, Set<string | null>>();
  const teams = target.principal.type === "user" ? (target.snapshot.teamsByUser.get(target.principal.id) ?? []) : [];
  for (const assignment of snapshot.bundle.assignments) {
    const mine =
      (target.principal.type === "user" && assignment.user === target.principal.id) ||
      (target.principal.type === "service_account" && assignment.serviceAccount === target.principal.id) ||
      (assignment.team !== undefined &&
        teams.includes(assignment.team) &&
        !snapshot.disabled.teams.has(assignment.team));
    if (!mine) continue;
    const apps = anywhere.get(assignment.role) ?? new Set();
    apps.add(assignment.app);
    anywhere.set(assignment.role, apps);
  }
  const rulesBySet = await heldRules(internals.db, snapshot, [...anywhere.keys()]);

  const check = (action: string, resource: LocatedResource) => {
    const loadInput = { principal: target.principal, credentialAppId: null, requestAppId: null, action, resource };
    if (
      locationProblem(target.snapshot, loadInput) ||
      moduleProblem(target.snapshot, action, resource.appId, target.principal)
    )
      return false;
    const loaded = loadRequest(target.snapshot, loadInput);
    const result = decide(loaded.sliceKey, loaded.policies, loaded.request);
    return result.allowed && result.errors.length === 0;
  };

  const modules: EffectivePermissions["modules"] = [];
  const items: { action: string; resourceType: string; resourceId: string; allowed: boolean; policies: string[] }[] =
    [];
  for (const module of definition.modules.values()) {
    if (input.module && module.id !== input.module) continue;
    const rows: EffectivePermissions["modules"][number]["actions"] = [];
    for (const action of [...definition.actions.values()].filter((a) => a.module === module.id)) {
      const types = action.resourceTypes
        .map((name) => module.resourceTypes.get(name))
        .filter((type) => type !== undefined);
      // In an App's grid, org-level actions don't apply.
      const relevant = types.filter((type) => !(input.appId && type.cedarType === "platform::Org"));
      if (relevant.length === 0) continue;
      const type = relevant[0] as NonNullable<(typeof relevant)[number]>;
      const where = type.cedarType === "platform::Org" ? null : (input.appId ?? ANY_APP);
      const base: LocatedResource = {
        cedarType: type.cedarType,
        id:
          type.cedarType === "platform::Org"
            ? orgId
            : type.cedarType === "platform::App"
              ? (where as string)
              : "effective",
        appId: where,
        attributes: {},
        tags: {},
        createdBy: null,
      };
      let state: "allowed" | "some" | "denied" = check(action.id, base) ? "allowed" : "denied";
      const limits: string[] = [];
      if (state === "denied") {
        // Allowed on some: a held Allow rule's witness is allowed (R17).
        for (const [roleId, apps] of anywhere) {
          for (const setId of snapshot.bundle.roles[roleId] ?? []) {
            for (const rule of rulesBySet.get(setId) ?? []) {
              if (rule.effect !== "allow" || rule.module !== module.id || rule.resourceType !== type.name) continue;
              const covered =
                rule.actions === "all" ||
                rule.actions.some(
                  (id) =>
                    id === action.id ||
                    (definition.groups.has(id) && actionsInGroup(definition, id).includes(action.id)),
                );
              if (!covered) continue;
              const locations = [...apps]
                .map((app) => app ?? where)
                .filter((app) => !input.appId || app === input.appId);
              for (const app of locations) {
                const values: {
                  attributes: Record<string, string>;
                  tags: Record<string, string>;
                  createdBy: string | null;
                } = { attributes: {}, tags: {}, createdBy: null };
                // The first resource value each condition's rule kind offers (feature 012, research R7).
                for (const condition of rule.conditions ?? []) {
                  const [witness] = conditionWitnesses(definition, condition);
                  Object.assign(values.attributes, witness?.attributes ?? {});
                  Object.assign(values.tags, witness?.tags ?? {});
                  if (witness?.createdByPrincipal) values.createdBy = target.principal.id;
                }
                const ids = rule.scope.kind === "resources" ? rule.scope.resourceIds : ["effective"];
                const appsToTry =
                  rule.scope.kind === "apps" ? rule.scope.appIds.filter((id) => app === ANY_APP || id === app) : [app];
                for (const location of appsToTry) {
                  for (const id of ids) {
                    if (
                      check(action.id, {
                        ...base,
                        appId: location,
                        id: type.cedarType === "platform::App" ? (location as string) : id,
                        ...values,
                      })
                    ) {
                      state = "some";
                      const summary = summarizeRule(definition, rule, { names: { apps: snapshot.bundle.labels.apps } });
                      const where2 = apps.has(null)
                        ? ""
                        : ` (App ${[...apps].map((a) => snapshot.bundle.labels.apps[a as string] ?? a).join(", ")})`;
                      const limit = `${summary}${where2}`;
                      if (!limits.includes(limit)) limits.push(limit);
                    }
                  }
                }
              }
            }
          }
        }
      }
      rows.push({ action: action.id, label: action.label, state, ...(limits.length ? { limits } : {}) });
      items.push({
        action: action.id,
        resourceType: base.cedarType,
        resourceId: base.id,
        allowed: state === "allowed",
        policies: [],
      });
    }
    if (rows.length) modules.push({ id: module.id, label: module.label, actions: rows });
  }
  await recordDecisions(internals.db, [
    {
      orgId,
      appId: input.appId,
      actor: actorOf(access.identity),
      source: accessContext(access).source,
      action: "batch",
      resourceType: null,
      resourceId: null,
      allowed: items.every((item) => item.allowed),
      policies: [],
      items: items.slice(0, 200),
      details: { simulated: true, effective: true, principal: input.principal },
    },
  ]);
  return { modules };
}

export type { RequestIdentity };
