/**
 * Checking access (contracts/server-authz.md, "Checking access"; research R9). Every check runs on the server with
 * Cedar, is recorded before it returns, and denies on any failure. A denial looks exactly like a missing resource.
 */
import "server-only";

import { cache } from "react";

import { newId } from "../../db/ids";
import { errorResponse, RateLimitedError } from "../api/errors";
import { recordModuleEvents } from "../audit/write";
import { authenticateRequest, type RequestIdentity, requireSession, unauthenticated } from "../auth/identity";
import { describeError } from "../shared/log-error";
import { type AuditActor, AuditWriteError, BATCH_LIMIT, type DecisionReason, recordDecisions } from "./audit";
import { syncBuiltIns } from "./builtins";
import type { ResourceRef } from "./declarations";
import { decide, loadCedar } from "./engine";
import { EventRefusedError, eventProblem, eventView } from "./events";
import type { AuthzInternals } from "./internals";
import { authzInternalsOf } from "./internals";
import {
  type Holding,
  type LocatedResource,
  loadRequest,
  locationProblem,
  moduleProblem,
  type PrincipalRef,
} from "./loader";
import { loadBundle, type OrgSnapshot, readVersions, requiredAttributes } from "./snapshot";
import { summarizeRule } from "./summaries";

export type RequestScope = { appId?: string | null };

export type Capabilities = { at: string; allowed: Record<string, boolean> };

export type CheckResult = {
  allowed: boolean;
  /** True when the resource couldn't be reached at all (another org or App, removed, unknown). */
  notFound: boolean;
  policies: string[];
  errors: string[];
  holdings: Holding[];
  reasons: DecisionReason[];
};

export type Access = {
  identity: RequestIdentity;
  /** Allowed: returns. Denied, failed or not in this org: calls notFound() (FR-013, FR-014). */
  authorize(action: string, resource: ResourceRef): Promise<void>;
  check(action: string, resource: ResourceRef): Promise<boolean>;
  /** One batch check and one audit record (FR-015, FR-032). Keeps the input order. */
  filter<T>(action: string, items: T[], toResource: (item: T) => ResourceRef): Promise<T[]>;
  /** For SQL scoping: "all", or the App ids where a held role could allow the action. */
  appsAllowing(action: string): Promise<"all" | string[]>;
  /** Yes-or-no decisions for client components (FR-016). One batch audit record. */
  capabilities(actions: string[], at: ResourceRef): Promise<Capabilities>;
  /** Feature 011: records the module's own events in the audit log. */
  audit: AuditRecorder;
};

/** A module event, as module code records it (specs/011-module-audit-api/contracts/console-api.md). */
export type ModuleEvent = {
  /** A declared event, such as "insights:query:run". */
  action: string;
  /** Omit for an event about no resource. An App-scoped type needs its appId. */
  resource?: { type: string; id: string; appId: string | null } | undefined;
  /** A JSON object, at most 16 KB in canonical form. Default {}. */
  details?: Record<string, unknown> | undefined;
};

export type AuditRecorder = {
  /**
   * Resolves once the event is written. Rejects with EventRefusedError when it can't be recorded, and with
   * AuditWriteError when the audit log can't be written, so the module can refuse the work.
   */
  record(event: ModuleEvent): Promise<{ id: string }>;
};

/** Which module an Access records events for (feature 011, research R2). Unbound: the action's declaring module. */
export type AccessBinding = { module?: string | null | undefined };

/** Thrown in development for a mistake in the calling code, such as an undeclared action. Still recorded as a deny. */
export class AuthzUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthzUsageError";
  }
}

const isDevelopment = () => process.env.NODE_ENV !== "production";

export function principalOf(identity: RequestIdentity): PrincipalRef {
  return identity.principal.type === "user"
    ? { type: "user", id: identity.principal.userId }
    : { type: "service_account", id: identity.principal.serviceAccountId };
}

export function actorOf(identity: RequestIdentity): AuditActor {
  return identity.principal.type === "user"
    ? { type: "user", id: identity.principal.userId, label: identity.principal.email }
    : { type: "service_account", id: identity.principal.serviceAccountId, label: identity.principal.name };
}

/** Runs the built-in sync once per process (research R7), retrying after a failure. */
export async function ensureReady(internals: AuthzInternals): Promise<void> {
  await loadCedar();
  internals.synced ??= syncBuiltIns(internals.db, internals.definition, (rules) =>
    rules.map((rule) => summarizeRule(internals.definition, rule)).join(" "),
  )
    .then(() => undefined)
    .catch((error) => {
      internals.synced = null;
      throw error;
    });
  await internals.synced;
}

/** The org's snapshot at its current version (research R8). */
export async function snapshotFor(internals: AuthzInternals, orgId: string): Promise<OrgSnapshot> {
  if (internals.faults.failSnapshot > 0) {
    internals.faults.failSnapshot--;
    throw new Error("Injected snapshot failure");
  }
  const versions = await readVersions(internals.db, orgId);
  return internals.cache.get(orgId, versions, () =>
    loadBundle(internals.db, internals.definition, orgId, versions, (rule) =>
      summarizeRule(internals.definition, rule as never),
    ),
  );
}

/** Where a resource is, or null when it's a type no installed module declares. */
export function locate(internals: AuthzInternals, orgId: string, resource: ResourceRef): LocatedResource | null {
  if (resource.type === "platform::Org") {
    return { cedarType: "platform::Org", id: orgId, appId: null, attributes: {}, tags: {}, createdBy: null };
  }
  if (resource.type === "platform::App") {
    const { id } = resource as { id: string };
    return { cedarType: "platform::App", id, appId: id, attributes: {}, tags: {}, createdBy: null };
  }
  const type = internals.definition.resourceTypesByCedar.get(resource.type);
  if (!type || type.module === "platform") return null;
  const ref = resource as Extract<ResourceRef, { appId: string | null }>;
  if (ref.appId === null && type.scope !== "org-or-app") return null;
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(ref.attributes ?? {})) {
    if (name in type.attributes && typeof value === "string") attributes[name] = value;
  }
  return {
    cedarType: type.cedarType,
    id: String(ref.id),
    appId: ref.appId,
    attributes,
    tags: type.tags ? { ...(ref.tags ?? {}) } : {},
    createdBy: ref.createdBy ?? null,
  };
}

/** Role, permission set and rule names for a decision's determining policies (FR-031). */
export function reasonsFor(snapshot: OrgSnapshot, policies: string[], holdings: Holding[]): DecisionReason[] {
  const { labels, roles } = snapshot.bundle;
  return policies.map((policy) => {
    const label = labels.policies[policy];
    if (!label) return { policy, kind: "rule" as const };
    if (label.kind !== "rule") {
      return { policy, kind: label.kind, permissionSet: label.permissionSet, rule: label.rule };
    }
    const holding = holdings.find((h) => (roles[h.roleId] ?? []).includes(label.permissionSetId as string));
    return {
      policy,
      kind: "rule" as const,
      role: holding ? labels.roles[holding.roleId] : undefined,
      permissionSet: label.permissionSet,
      rule: label.rule,
    };
  });
}

export type CheckInput = {
  identity: RequestIdentity;
  scope: RequestScope;
  action: string;
  resource: ResourceRef;
  /** Leave out guardrails, for the granting check (research R11). */
  withoutGuardrails?: boolean;
  /** Use this principal instead of the identity's, for the simulator. */
  principal?: PrincipalRef;
  /**
   * Leave out the license gate (feature 009), for the shell's menus only: whether a paid module's item would be
   * allowed if the license allowed it, so a locked module's items lead to the renewal screen (FR-017a). Never for
   * access to anything.
   */
  ignoreLicense?: boolean;
};

/** One decision, not recorded. Never throws for data or engine problems: those are a deny. */
export async function decideOne(
  internals: AuthzInternals,
  input: CheckInput,
  snapshot?: OrgSnapshot,
): Promise<CheckResult> {
  const denied = (errors: string[], notFound = false): CheckResult => ({
    allowed: false,
    notFound,
    policies: [],
    errors,
    holdings: [],
    reasons: [],
  });
  const orgId = input.identity.orgId;
  if (!orgId) return denied(["no current org"], true);
  if (!internals.definition.actions.has(input.action)) {
    if (isDevelopment())
      throw new AuthzUsageError(`Unknown action "${input.action}": no installed module declares it.`);
    return denied([`unknown action ${input.action}`]);
  }
  const located = locate(internals, orgId, input.resource);
  if (!located) {
    if (isDevelopment())
      throw new AuthzUsageError(`Unknown resource type "${input.resource.type}" for "${input.action}".`);
    return denied([`unknown resource type ${input.resource.type}`], true);
  }
  // A check that leaves out an attribute every resource of the type has is denied: a Deny rule that tests the
  // attribute wouldn't apply to it otherwise.
  const declared = internals.definition.resourceTypesByCedar.get(located.cedarType);
  // The console's page gate asks about a probe, a resource with id "*" and no attributes (console/gates.ts): it's a
  // coarse gate before the page authorizes each real resource, so the rule doesn't apply to it.
  const missing =
    declared && located.id !== "*"
      ? requiredAttributes(declared).find((name) => !(name in located.attributes))
      : undefined;
  if (missing) {
    if (isDevelopment()) {
      throw new AuthzUsageError(
        `A check on ${located.cedarType} must pass its "${missing}" attribute: the module declares it required.`,
      );
    }
    return denied([`${located.cedarType} needs its ${missing} attribute`]);
  }
  let current: OrgSnapshot;
  try {
    await ensureReady(internals);
    current = snapshot ?? (await snapshotFor(internals, orgId));
  } catch (error) {
    return denied([error instanceof Error ? error.message : String(error)]);
  }
  const located2 = {
    credentialAppId: input.identity.appId,
    requestAppId: input.scope.appId ?? null,
    resource: located,
  };
  const principal = input.principal ?? principalOf(input.identity);
  const problem =
    locationProblem(current, located2) ??
    moduleProblem(
      input.ignoreLicense ? { ...current, paidModules: null } : current,
      input.action,
      located.appId,
      principal,
      internals.definition.actions.get(input.action)?.level,
    );
  if (problem) return denied([problem], true);
  const action = internals.definition.actions.get(input.action);
  // The full Cedar type, as Go's authorizer compares it: another module's type of the same name doesn't count.
  const declaredTypes = internals.definition.modules.get(action?.module ?? "")?.resourceTypes;
  if (action && !action.resourceTypes.some((name) => declaredTypes?.get(name)?.cedarType === located.cedarType)) {
    if (isDevelopment()) throw new AuthzUsageError(`"${input.action}" doesn't apply to ${located.cedarType}.`);
    return denied([`${input.action} doesn't apply to ${located.cedarType}`]);
  }
  try {
    const loaded = loadRequest(
      current,
      { ...located2, principal, action: input.action },
      { includeGuardrails: !input.withoutGuardrails },
    );
    const decision = decide(loaded.sliceKey, loaded.policies, loaded.request);
    return {
      // A policy that errors is a failure to evaluate, so the request is denied (constitution Principle III).
      allowed: decision.allowed && decision.errors.length === 0,
      notFound: false,
      policies: decision.policies,
      errors: decision.errors,
      holdings: loaded.holdings,
      reasons: reasonsFor(current, decision.policies, loaded.holdings),
    };
  } catch (error) {
    return denied([error instanceof Error ? error.message : String(error)]);
  }
}

function resourceLabel(orgId: string, resource: ResourceRef): { type: string; id: string } {
  if (resource.type === "platform::Org") return { type: resource.type, id: orgId };
  return { type: resource.type, id: String((resource as { id: string }).id) };
}

export type AccessContext = {
  internals: AuthzInternals;
  scope: RequestScope;
  source: string;
  /** Decides many action and resource pairs as one batch audit record (feature 007's shell). */
  batch(
    pairs: { action: string; resource: ResourceRef; ignoreLicense?: boolean }[],
    summaryAction: string,
  ): Promise<boolean[]>;
};

const accessContexts = new WeakMap<Access, AccessContext>();

/** The internals behind an Access, for the admin functions that take one. */
export function accessContext(access: Access): AccessContext {
  const context = accessContexts.get(access);
  if (!context) throw new Error("Pass an Access from getAccess, requireAccess or authorizeRequest.");
  return context;
}

/** An Access for an identity (contracts/server-authz.md). Exported for route handlers and tests. */
export function createAccess(
  internals: AuthzInternals,
  identity: RequestIdentity,
  scope: RequestScope = {},
  source = "console",
  binding: AccessBinding = {},
): Access {
  const actor = actorOf(identity);
  const record = async (input: Parameters<typeof recordDecisions>[1][number]) => recordDecisions(internals.db, [input]);

  async function checkRecorded(action: string, resource: ResourceRef): Promise<boolean> {
    const result = await decideOne(internals, { identity, scope, action, resource });
    const label = resourceLabel(identity.orgId ?? "", resource);
    if (!identity.orgId) return false;
    try {
      await record({
        orgId: identity.orgId,
        appId: scope.appId ?? identity.appId ?? null,
        actor,
        source,
        action,
        resourceType: label.type,
        resourceId: label.id,
        allowed: result.allowed,
        policies: result.policies,
        reasons: result.reasons,
        details: {
          via: identity.via,
          ...(identity.appId ? { credentialApp: identity.appId } : {}),
          ...(identity.credentialLabel ? { key: identity.credentialLabel } : {}),
          ...(result.errors.length ? { error: result.errors.join("; ") } : {}),
          ...(result.notFound ? { notFound: true } : {}),
        },
      });
    } catch (error) {
      if (error instanceof AuditWriteError) {
        console.error(
          "[core-platform] authorization refused: the audit record couldn't be written",
          describeError(error.cause),
        );
        return false;
      }
      throw error;
    }
    return result.allowed;
  }

  async function batch(
    pairs: { action: string; resource: ResourceRef; ignoreLicense?: boolean }[],
    summaryAction: string,
  ): Promise<boolean[]> {
    if (!identity.orgId) return pairs.map(() => false);
    const results: boolean[] = [];
    for (let start = 0; start < Math.max(pairs.length, 1); start += BATCH_LIMIT) {
      const chunk = pairs.slice(start, start + BATCH_LIMIT);
      if (chunk.length === 0) break;
      // One snapshot for the whole batch: the version counter is read once, not once per item (research R8).
      let snapshot: OrgSnapshot | undefined;
      try {
        await ensureReady(internals);
        snapshot = await snapshotFor(internals, identity.orgId);
      } catch {
        snapshot = undefined; // each item then denies with the error
      }
      const decisions = [];
      for (const pair of chunk)
        decisions.push({ pair, result: await decideOne(internals, { identity, scope, ...pair }, snapshot) });
      try {
        await recordDecisions(internals.db, [
          {
            orgId: identity.orgId,
            appId: scope.appId ?? identity.appId ?? null,
            actor,
            source,
            action: summaryAction,
            resourceType: null,
            resourceId: null,
            allowed: decisions.every((d) => d.result.allowed),
            policies: decisions.flatMap((d) => d.result.policies),
            items: decisions.map(({ pair, result }) => {
              const label = resourceLabel(identity.orgId as string, pair.resource);
              return {
                action: pair.action,
                resourceType: label.type,
                resourceId: label.id,
                ...(pair.ignoreLicense ? { licenseIgnored: true } : {}),
                allowed: result.allowed,
                policies: result.policies,
                ...(result.errors.length ? { error: result.errors.join("; ") } : {}),
              };
            }),
            details: {
              via: identity.via,
              ...(identity.appId ? { credentialApp: identity.appId } : {}),
              ...(identity.credentialLabel ? { key: identity.credentialLabel } : {}),
            },
          },
        ]);
      } catch (error) {
        if (error instanceof AuditWriteError) {
          console.error(
            "[core-platform] authorization refused: the audit record couldn't be written",
            describeError(error.cause),
          );
          results.push(...chunk.map(() => false));
          continue;
        }
        throw error;
      }
      results.push(...decisions.map((d) => d.result.allowed));
    }
    return results;
  }

  const access: Access = {
    identity,
    async authorize(action, resource) {
      if (!(await checkRecorded(action, resource))) {
        const { notFound } = await import("next/navigation");
        notFound();
      }
    },
    check: checkRecorded,
    async filter(action, items, toResource) {
      const allowed = await batch(
        items.map((item) => ({ action, resource: toResource(item) })),
        action,
      );
      return items.filter((_, index) => allowed[index]);
    },
    async appsAllowing(action) {
      if (!identity.orgId || !internals.definition.actions.has(action)) return [];
      try {
        await ensureReady(internals);
        const snapshot = await snapshotFor(internals, identity.orgId);
        const principal = principalOf(identity);
        const holdingsAnywhere = snapshot.bundle.assignments.filter((assignment) => {
          if (principal.type === "user") {
            if (snapshot.disabled.users.has(principal.id)) return false;
            const teams = (snapshot.teamsByUser.get(principal.id) ?? []).filter((t) => !snapshot.disabled.teams.has(t));
            return (
              assignment.user === principal.id || (assignment.team !== undefined && teams.includes(assignment.team))
            );
          }
          return !snapshot.disabled.serviceAccounts.has(principal.id) && assignment.serviceAccount === principal.id;
        });
        let apps: "all" | string[] = holdingsAnywhere.some((h) => h.app === null)
          ? "all"
          : [...new Set(holdingsAnywhere.map((h) => h.app as string))].filter(
              (app) => !snapshot.disabled.apps.has(app),
            );
        const limit = identity.appId ?? scope.appId ?? null;
        if (limit) apps = apps === "all" || apps.includes(limit) ? [limit] : [];
        return apps;
      } catch {
        return [];
      }
    },
    audit: {
      async record(event) {
        const orgId = identity.orgId;
        if (!orgId) throw new EventRefusedError("the org isn't available");
        let snapshot: OrgSnapshot;
        try {
          await ensureReady(internals);
          snapshot = await snapshotFor(internals, orgId);
        } catch {
          // Fail closed, as checks do: an event that can't be checked isn't recorded.
          throw new EventRefusedError("the org isn't available");
        }
        const checked = eventProblem(internals.definition, eventView(snapshot), {
          org: orgId,
          callerOrg: orgId,
          credentialApp: identity.appId,
          requestApp: scope.appId ?? null,
          app: null,
          boundModule: binding.module ?? null,
          action: event.action,
          resource: event.resource,
          details: event.details,
        });
        if ("reason" in checked) throw new EventRefusedError(checked.reason);
        const id = newId();
        await recordModuleEvents(internals.db, [
          {
            id,
            orgId,
            appId: checked.appId,
            module: checked.module,
            actor,
            action: event.action,
            resourceType: event.resource?.type ?? null,
            resourceId: event.resource ? String(event.resource.id) : null,
            source,
            details: checked.details,
          },
        ]);
        return { id };
      },
    },
    async capabilities(actions, at) {
      const unique = [...new Set(actions)].slice(0, BATCH_LIMIT);
      const allowed = await batch(
        unique.map((action) => ({ action, resource: at })),
        unique.length === 1 ? (unique[0] as string) : "batch",
      );
      const label = resourceLabel(identity.orgId ?? "", at);
      return {
        at: `${label.type}:${label.id}`,
        allowed: Object.fromEntries(unique.map((action, index) => [action, allowed[index] ?? false])),
      };
    },
  };
  accessContexts.set(access, { internals, scope, source, batch });
  return access;
}

/** The same request's Access, recording events for one module only (feature 011): module pages and actions get one. */
export function bindAccess(access: Access, module: string): Access {
  const context = accessContext(access);
  return createAccess(context.internals, access.identity, context.scope, context.source, { module });
}

const sessionAccess = cache(async (authz: object, appId: string | null): Promise<Access> => {
  const internals = authzInternalsOf(authz);
  const identity = await requireSession(internals.auth, { requireOrg: true });
  return createAccess(internals, identity, { appId });
});

/** The request's Access, memoized per request and scope. Unauthenticated: redirects to sign-in. */
export function getAccess(authz: object, scope: RequestScope = {}): Promise<Access> {
  return sessionAccess(authz, scope.appId ?? null);
}

/** For pages: requireSession with requireOrg, then authorize. The resource defaults to the current org. */
export async function requireAccess(
  authz: object,
  input: { action: string; resource?: ResourceRef; returnTo?: string } & RequestScope,
): Promise<Access> {
  const internals = authzInternalsOf(authz);
  const identity = await requireSession(internals.auth, {
    requireOrg: true,
    ...(input.returnTo ? { returnTo: input.returnTo } : {}),
  });
  const access = createAccess(internals, identity, { appId: input.appId ?? null });
  await access.authorize(input.action, input.resource ?? { type: "platform::Org" });
  return access;
}

/** The 404 every denial answers with, the same as for a missing record (constitution Principle II). */
export function notFoundResponse(): Response {
  return errorResponse("not_found");
}

/** For route handlers: the access, or a 401 or 404 Response to return as is. */
export async function authorizeRequest(
  authz: object,
  request: Request,
  action: string,
  resource: ResourceRef | ((access: Access) => Promise<ResourceRef | null>),
  scope: RequestScope = {},
): Promise<{ access: Access } | Response> {
  const internals = authzInternalsOf(authz);
  let identity: RequestIdentity | null;
  try {
    identity = await authenticateRequest(internals.auth, request);
  } catch (error) {
    // A service account key over its request limit (feature 008, FR-013a).
    if (error instanceof RateLimitedError) return error.response();
    throw error;
  }
  if (!identity) return unauthenticated();
  if (!identity.orgId) return notFoundResponse();
  const access = createAccess(internals, identity, scope);
  const target = typeof resource === "function" ? await resource(access) : resource;
  if (!target) return notFoundResponse();
  if (!(await access.check(action, target))) return notFoundResponse();
  return { access };
}

/** Fetches pages until one is full or the data ends; reports "more" without totals (FR-015). */
export async function paginateAuthorized<T>(input: {
  access: Access;
  action: string;
  pageSize: number;
  fetch: (cursor: string | null, limit: number) => Promise<{ items: T[]; next: string | null }>;
  toResource: (item: T) => ResourceRef;
  cursor?: string | null;
}): Promise<{ items: T[]; next: string | null }> {
  const pageSize = Math.min(Math.max(1, Math.floor(input.pageSize)), 100);
  const items: T[] = [];
  const resume = decodeResume(input.cursor ?? null);
  let cursor = resume.cursor;
  let skip = resume.skip;
  for (let rounds = 0; rounds < 50; rounds++) {
    const fetched = await input.fetch(cursor, pageSize);
    const page = { items: fetched.items.slice(skip), next: fetched.next };
    const offset = skip;
    skip = 0;
    const allowed = await input.access.filter(input.action, page.items, input.toResource);
    for (const [index, item] of page.items.entries()) {
      if (!allowed.includes(item)) continue;
      items.push(item);
      if (items.length === pageSize) {
        // The rest of this page is fetched again from here next time, so nothing is skipped.
        const rest = page.items.slice(index + 1);
        if (rest.length === 0) return { items, next: page.next };
        return { items, next: encodeResume(cursor, offset + index + 1) };
      }
    }
    if (!page.next) return { items, next: null };
    cursor = page.next;
  }
  return { items, next: cursor };
}

function decodeResume(cursor: string | null): { cursor: string | null; skip: number } {
  if (!cursor?.startsWith("r1.")) return { cursor, skip: 0 };
  try {
    const value = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8")) as {
      cursor: string | null;
      skip: number;
    };
    return { cursor: value.cursor, skip: Math.max(0, Math.floor(value.skip)) };
  } catch {
    return { cursor: null, skip: 0 };
  }
}

/** A cursor meaning "this underlying page, from this position". Opaque to callers. */
function encodeResume(cursor: string | null, skip: number): string {
  return `r1.${Buffer.from(JSON.stringify({ cursor, skip })).toString("base64url")}`;
}
