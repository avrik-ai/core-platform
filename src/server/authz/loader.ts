/**
 * The entity loader (data-model.md, "Entity model"; research R4): for one request, which roles apply where the
 * resource is, the Cedar entities, and the policy slice. The Go helper implements the same steps, and the shared
 * fixtures prove both agree.
 */
import "server-only";

import type { CedarEntity, CedarRequest } from "./engine";
import type { OrgSnapshot } from "./snapshot";
import { createHash } from "node:crypto";

export type PrincipalRef = { type: "user" | "service_account"; id: string };

/** A resource after the platform has worked out its type and location. */
export type LocatedResource = {
  cedarType: string;
  id: string;
  /** The App the resource is in, or the App itself; null for org-level resources. */
  appId: string | null;
  attributes: Record<string, string>;
  tags: Record<string, string>;
  createdBy: string | null;
};

export type Holding = {
  roleId: string;
  /** How the principal holds it: directly, or through a team. */
  via: { kind: "direct" } | { kind: "team"; teamId: string };
  /** The assignment's App, or null for the whole org. */
  appId: string | null;
  assignmentId: string;
};

export type LoadInput = {
  principal: PrincipalRef;
  /** The App a credential is limited to. */
  credentialAppId: string | null;
  /** The App the request is in, such as the one in the URL. */
  requestAppId: string | null;
  action: string;
  resource: LocatedResource;
};

export type LoadedRequest = {
  request: CedarRequest;
  policies: Record<string, string>;
  sliceKey: string;
  holdings: Holding[];
};

const ORG = "platform::Org";
const APP = "platform::App";
const ROLE = "platform::Role";
const SET = "platform::PermissionSet";
const TEAM = "platform::Team";

const uid = (type: string, id: string) => ({ type, id });

/** Loader step 1: whether the resource can be reached at all. Anything else is not found (FR-014). */
export function locationProblem(
  snapshot: OrgSnapshot,
  input: Pick<LoadInput, "credentialAppId" | "requestAppId" | "resource">,
): string | null {
  const { appId } = input.resource;
  if (appId !== null && (!snapshot.apps.has(appId) || snapshot.disabled.apps.has(appId))) return "app-not-in-org";
  if (input.requestAppId && appId !== null && appId !== input.requestAppId) return "other-app";
  if (input.credentialAppId && appId !== input.credentialAppId) return "outside-credential-app";
  return null;
}

/**
 * The module gates. Enablement (feature 005, FR-020, research R9): a module's action on a resource in an App where the
 * module isn't on is denied as not found. Entitlement (features 007 and 009, contracts/authz-bundle.md): a paid
 * module's action needs a license that isn't locked; from the read-only stage only reading actions are allowed; a
 * user needs one of the module's seats when it has a seat limit; and an App over a lowered App limit is refused.
 * Org-level resources and platform actions aren't enablement-gated, and platform actions are never license-gated.
 * Times are compared with the clock, so a stage takes effect without a new snapshot (FR-014).
 *
 * `level` defaults to the level the bundle declares for the action; an action with no level counts as not reading.
 * The principal type matters only for seats: service accounts never need one (FR-029).
 */
export function moduleProblem(
  snapshot: OrgSnapshot,
  action: string,
  appId: string | null,
  principal: PrincipalRef | null,
  level: string | undefined = snapshot.actionLevels.get(action),
  now: number = Date.now(),
): string | null {
  const module = action.slice(0, action.indexOf(":"));
  // Feature 012: an extension's action is gated by its licensed feature. Without a license, its security settings stay
  // viewable and removable, and only changing them is refused (FR-026, research R10).
  const extension = snapshot.extensionActions.get(action);
  if (extension) return featureProblem(snapshot, extension.feature, extension.use, now);
  if (module === "platform" || module === "") return null;
  if (snapshot.paidModules?.has(module)) {
    // 1. Not entitled, or locked.
    if (!snapshot.entitlements.has(module)) return "module-not-entitled";
    const terms = snapshot.licensing.get(module);
    if (terms) {
      if (terms.lockedAt !== null && now >= terms.lockedAt) return "module-not-entitled";
    } else {
      // 2. A bundle from before feature 009: 007's rule on the expiry.
      const expires = snapshot.entitlements.get(module);
      if (expires !== null && expires !== undefined && !(expires > now)) return "module-not-entitled";
    }
    if (terms) {
      // 3. Read-only: only reading actions.
      if (terms.readOnlyAt !== null && now >= terms.readOnlyAt && level !== "read") return "module-read-only";
      // 4. Seats, for users only.
      if (terms.seats && principal?.type === "user" && !terms.seats.has(principal.id)) return "module-no-seat";
      // 5. An App over a lowered App limit.
      if (appId !== null && terms.overLimitApps.has(appId)) return "module-over-limit";
    }
  }
  if (appId === null) return null;
  return snapshot.appModules.get(appId)?.has(module) ? null : "module-off";
}

/** The license refusal for an extension action, or null. `read` and `remove` always work. */
export function featureProblem(
  snapshot: OrgSnapshot,
  feature: string,
  use: "read" | "remove" | "change",
  now: number = Date.now(),
): string | null {
  if (use !== "change" || !snapshot.paidModules) return null;
  if (!snapshot.entitlements.has(feature)) return "module-not-entitled";
  const terms = snapshot.licensing.get(feature);
  if (terms?.lockedAt !== null && terms?.lockedAt !== undefined && now >= terms.lockedAt) return "module-not-entitled";
  if (terms?.readOnlyAt !== null && terms?.readOnlyAt !== undefined && now >= terms.readOnlyAt)
    return "module-read-only";
  return null;
}

/** Loader steps 2 to 4: the roles that apply to the principal where the resource is. */
export function holdingsFor(
  snapshot: OrgSnapshot,
  principal: PrincipalRef,
  appId: string | null,
): { holdings: Holding[]; teams: string[] } {
  const { bundle, disabled } = snapshot;
  if (principal.type === "user" && disabled.users.has(principal.id)) return { holdings: [], teams: [] };
  if (principal.type === "service_account" && disabled.serviceAccounts.has(principal.id))
    return { holdings: [], teams: [] };
  const teams =
    principal.type === "user"
      ? (snapshot.teamsByUser.get(principal.id) ?? []).filter((team) => !disabled.teams.has(team))
      : [];
  const holdings: Holding[] = [];
  const candidates = [
    ...(snapshot.assignmentsByHolder.get(principal.type === "user" ? `user:${principal.id}` : `sa:${principal.id}`) ??
      []),
    ...teams.flatMap((team) => snapshot.assignmentsByHolder.get(`team:${team}`) ?? []),
  ];
  for (const assignment of candidates) {
    if (!bundle.roles[assignment.role]) continue;
    if (assignment.app !== null && (assignment.app !== appId || disabled.apps.has(assignment.app))) continue;
    let via: Holding["via"] | null = null;
    if (principal.type === "user" && assignment.user === principal.id) via = { kind: "direct" };
    else if (principal.type === "service_account" && assignment.serviceAccount === principal.id)
      via = { kind: "direct" };
    else if (assignment.team && teams.includes(assignment.team)) via = { kind: "team", teamId: assignment.team };
    if (via) holdings.push({ roleId: assignment.role, via, appId: assignment.app, assignmentId: assignment.id });
  }
  return { holdings, teams };
}

function actionEntities(snapshot: OrgSnapshot, action: string): CedarEntity[] {
  const entities: CedarEntity[] = [];
  const seen = new Set<string>();
  const queue = [action];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const parents = snapshot.actionParents.get(id) ?? [];
    entities.push({
      uid: uid("platform::Action", id),
      attrs: {},
      parents: parents.map((parent) => uid("platform::Action", parent)),
    });
    queue.push(...parents);
  }
  return entities;
}

/** Slices depend only on the snapshot, the App, the reachable sets and whether guardrails count, so they're reused. */
const slices = new WeakMap<OrgSnapshot, Map<string, { policies: Record<string, string>; sliceKey: string }>>();

/** The action and every group above it. */
function actionAndAncestors(snapshot: OrgSnapshot, action: string): Set<string> {
  const seen = new Set<string>();
  const queue = [action];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(snapshot.actionParents.get(id) ?? []));
  }
  return seen;
}

function sliceFor(
  snapshot: OrgSnapshot,
  appId: string | null,
  setIds: Set<string>,
  includeGuardrails: boolean,
  action: string,
) {
  const { bundle } = snapshot;
  const cacheKey = `${appId ?? ""}|${includeGuardrails}|${action}|${[...setIds].sort().join(",")}`;
  let cache = slices.get(snapshot);
  if (!cache) {
    cache = new Map();
    slices.set(snapshot, cache);
  }
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  // A policy naming other actions can't match, so leaving it out changes neither the decision nor its reasons.
  const wanted = actionAndAncestors(snapshot, action);
  const relevant = (id: string) => {
    const actions = bundle.labels.policies[id]?.actions;
    return actions === undefined || actions === "all" || actions.some((name) => wanted.has(name));
  };
  const policies: Record<string, string> = {};
  for (const id of bundle.system) policies[id] = bundle.policies[id] as string;
  if (includeGuardrails) {
    for (const guardrail of bundle.guardrails) {
      const covers = guardrail.apps === "all" || (appId !== null && guardrail.apps.includes(appId));
      if (covers && bundle.policies[guardrail.policy] && relevant(guardrail.policy))
        policies[guardrail.policy] = bundle.policies[guardrail.policy] as string;
    }
  }
  for (const set of setIds) {
    for (const id of bundle.permissionSets[set] ?? []) if (relevant(id)) policies[id] = bundle.policies[id] as string;
  }
  const entry = { policies, sliceKey: sliceKey(policies) };
  if (cache.size > 1000) cache.clear();
  cache.set(cacheKey, entry);
  return entry;
}

function sliceKey(policies: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const id of Object.keys(policies).sort())
    hash
      .update(id)
      .update("\0")
      .update(policies[id] as string)
      .update("\0");
  return hash.digest("hex");
}

/** Loader steps 5 to 8: the entities, context and policy slice for one request. Call locationProblem first. */
export function loadRequest(
  snapshot: OrgSnapshot,
  input: LoadInput,
  options: { includeGuardrails?: boolean } = {},
): LoadedRequest {
  const { bundle } = snapshot;
  const { resource, principal } = input;
  const { holdings, teams } = holdingsFor(snapshot, principal, resource.appId);

  const directRoles = new Set(holdings.filter((h) => h.via.kind === "direct").map((h) => h.roleId));
  const teamRoles = new Map<string, Set<string>>();
  for (const holding of holdings) {
    if (holding.via.kind !== "team") continue;
    const set = teamRoles.get(holding.via.teamId) ?? new Set<string>();
    set.add(holding.roleId);
    teamRoles.set(holding.via.teamId, set);
  }
  const roleIds = new Set(holdings.map((holding) => holding.roleId));

  const principalType = principal.type === "user" ? "platform::User" : "platform::ServiceAccount";
  const entities: CedarEntity[] = [
    {
      uid: uid(principalType, principal.id),
      attrs: {},
      parents: [...teams.map((team) => uid(TEAM, team)), ...[...directRoles].map((role) => uid(ROLE, role))],
    },
  ];
  for (const team of teams) {
    entities.push({
      uid: uid(TEAM, team),
      attrs: {},
      parents: [...(teamRoles.get(team) ?? [])].map((role) => uid(ROLE, role)),
    });
  }
  const setIds = new Set<string>();
  for (const role of roleIds) {
    const sets = bundle.roles[role] ?? [];
    for (const set of sets) setIds.add(set);
    entities.push({ uid: uid(ROLE, role), attrs: {}, parents: sets.map((set) => uid(SET, set)) });
  }
  for (const set of setIds) entities.push({ uid: uid(SET, set), attrs: {}, parents: [] });

  entities.push({ uid: uid(ORG, bundle.org), attrs: {}, parents: [] });
  if (resource.appId !== null)
    entities.push({ uid: uid(APP, resource.appId), attrs: {}, parents: [uid(ORG, bundle.org)] });
  if (resource.cedarType !== ORG && resource.cedarType !== APP) {
    const attrs: Record<string, unknown> = { ...resource.attributes };
    if (resource.createdBy) attrs.createdBy = { __entity: uid("platform::User", resource.createdBy) };
    entities.push({
      uid: uid(resource.cedarType, resource.id),
      attrs,
      parents: [resource.appId !== null ? uid(APP, resource.appId) : uid(ORG, bundle.org)],
      tags: { ...resource.tags },
    });
  }
  if (input.credentialAppId && input.credentialAppId !== resource.appId) {
    entities.push({ uid: uid(APP, input.credentialAppId), attrs: {}, parents: [uid(ORG, bundle.org)] });
  }
  entities.push(...actionEntities(snapshot, input.action));

  const context: Record<string, unknown> = { org: { __entity: uid(ORG, bundle.org) } };
  if (input.credentialAppId) context.credentialApp = { __entity: uid(APP, input.credentialAppId) };

  const { policies, sliceKey: key } = sliceFor(
    snapshot,
    resource.appId,
    setIds,
    options.includeGuardrails !== false,
    input.action,
  );

  const resourceUid =
    resource.cedarType === ORG
      ? uid(ORG, bundle.org)
      : resource.cedarType === APP
        ? uid(APP, resource.id)
        : uid(resource.cedarType, resource.id);
  return {
    request: {
      principal: uid(principalType, principal.id),
      action: uid("platform::Action", input.action),
      resource: resourceUid,
      context,
      entities,
    },
    policies,
    sliceKey: key,
    holdings,
  };
}
