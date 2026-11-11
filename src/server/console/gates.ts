/**
 * The console's coarse gate (feature 007, research R7). A page, nav item, dashboard or Admin item names an action; the
 * console asks Cedar whether the person may take it on a probe: a resource of the action's own type, with id "*", in
 * the current App, or at the org for Admin items.
 *
 * Rules compile their conditions as `resource has attr && ...`, so a probe with no attributes never errors:
 * unconditional permits allow it, and conditional forbids don't apply. A person whose only permits are conditional
 * (say, only sandbox data sources) is refused the coarse gate. That fails closed (constitution Principle III); module
 * pages still authorize each real resource themselves.
 */
import "server-only";

import type { ResourceRef } from "../authz/declarations";
import type { AuthzDefinition } from "../authz/schema";

export const PROBE_ID = "*";

/** Whether `action` is a platform action that can be granted for the whole org or for one App (feature 008, R2). */
export function appliesToOrgAndApps(definition: AuthzDefinition, action: string): boolean {
  const declared = definition.actions.get(action);
  return (
    declared?.module === "platform" && declared.resourceTypes.includes("Org") && declared.resourceTypes.includes("App")
  );
}

/** The resource to check `action` against, in an App or at the org (appId null). Null when none fits. */
export function probeFor(definition: AuthzDefinition, action: string, appId: string | null): ResourceRef | null {
  const declared = definition.actions.get(action);
  if (!declared) return null;
  const module = definition.modules.get(declared.module);
  if (!module) return null;
  if (declared.module === "platform") {
    if (appId !== null && declared.resourceTypes.includes("App")) return { type: "platform::App", id: appId };
    return declared.resourceTypes.includes("Org") ? { type: "platform::Org" } : null;
  }
  for (const name of declared.resourceTypes) {
    const type = module.resourceTypes.get(name);
    if (!type) continue;
    if (appId !== null) return { type: type.cedarType, id: PROBE_ID, appId, attributes: {} };
    if (type.scope === "org-or-app") return { type: type.cedarType, id: PROBE_ID, appId: null, attributes: {} };
  }
  return null;
}
