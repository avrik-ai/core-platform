/**
 * Module events (feature 011, research R2 and R6): the checks made when an event is recorded, and the console's
 * recorder behind `access.audit`. The checks read only what a backend's bundle also holds, so go/authz/events.go and
 * python/src/avrik_core_platform/authz/_events.py make them in the same order with the same reasons, and the shared
 * fixtures (go/authz/testdata/events.json) hold all three to that.
 */
import "server-only";

import { checkDetails, type DetailsCheck } from "../audit/event-rules";
import type { AuthzDefinition } from "./schema";

/** A refused event. `reason` is one of the shared reasons in specs/011-module-audit-api/contracts/backend-api.md. */
export class EventRefusedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`The event was refused: ${reason}`);
    this.name = "EventRefusedError";
    this.reason = reason;
  }
}

/** What the checks need from an org's snapshot or bundle. */
export type EventView = {
  apps: Set<string>;
  disabledApps: Set<string>;
  appModules: Map<string, Set<string>>;
};

export type EventInput = {
  /** The event's org. In the console, the identity's. */
  org: string | null;
  /** The caller's org, or undefined when there's no caller (a backend acting on its own). */
  callerOrg?: string | undefined;
  /** The App the caller's credential is limited to. */
  credentialApp: string | null;
  /** The console request's App scope, or null. Backends have none. */
  requestApp: string | null;
  /** An App given with the event itself (backends), or null. */
  app: string | null;
  /** The module the console bound this access to, or null. */
  boundModule: string | null;
  action: string;
  resource?: { type: string; id: string; appId: string | null } | undefined;
  details?: unknown;
};

export type CheckedEvent = {
  module: string;
  org: string;
  appId: string | null;
  details: NonNullable<DetailsCheck["details"]>;
  /** The details' canonical text, whose UTF-8 length the size limit counts. */
  canonical: string;
};

/**
 * The first reason an event can't be recorded, or the event as it will be recorded. The order is part of the
 * contract: every language reports the first problem in this order.
 */
export function eventProblem(
  definition: Pick<AuthzDefinition, "events" | "resourceTypesByCedar">,
  view: EventView,
  input: EventInput,
): { reason: string } | CheckedEvent {
  const hasCaller = input.callerOrg !== undefined;
  if (!hasCaller && !input.org) return { reason: "an org is required without a caller" };
  if (hasCaller && input.org && input.org !== input.callerOrg) return { reason: "the caller is in another org" };
  const org = input.org ? input.org : (input.callerOrg as string);

  const event = definition.events.get(input.action);
  if (!event) return { reason: `${input.action} isn't a declared event` };
  if (input.boundModule && event.module !== input.boundModule)
    return { reason: `${input.action} isn't an event of module ${input.boundModule}` };

  const resource = input.resource;
  if (!resource && event.resourceTypes.length > 0) return { reason: `${input.action} needs a resource` };
  if (resource && !event.resourceTypes.includes(resource.type))
    return { reason: `${resource.type} isn't a resource type of ${input.action}` };
  if (resource && resource.appId === null && definition.resourceTypesByCedar.get(resource.type)?.scope !== "org-or-app")
    return { reason: `${resource.type} needs an App` };

  let appId: string | null;
  if (resource) {
    appId = resource.appId;
    if (input.app && input.app !== appId) return { reason: "the resource is in another App" };
    if (input.requestApp && appId !== null && appId !== input.requestApp)
      return { reason: "the resource is in another App" };
  } else {
    appId = input.app ?? input.requestApp;
  }
  if (appId !== null && (!view.apps.has(appId) || view.disabledApps.has(appId)))
    return { reason: "the App isn't in the org" };
  if (input.credentialApp && appId !== input.credentialApp)
    return { reason: "the credential is limited to another App" };
  // Org-level events have no App to turn a module on in. Paid-module gates aren't consulted (FR-011).
  if (appId !== null && !view.appModules.get(appId)?.has(event.module))
    return { reason: "the module is off in the App" };

  const details = checkDetails(input.details);
  if (details.problem !== null) return { reason: details.problem };
  return { module: event.module, org, appId, details: details.details, canonical: details.canonical };
}

/** The snapshot's part the checks use. */
export function eventView(snapshot: {
  apps: Set<string>;
  disabled: { apps: Set<string> };
  appModules: Map<string, Set<string>>;
}): EventView {
  return { apps: snapshot.apps, disabledApps: snapshot.disabled.apps, appModules: snapshot.appModules };
}
