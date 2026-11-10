/**
 * The authorization test matrix (FR-040, research R22): for every registered action, the cases a product must prove.
 * The product performs each case against its real page, action or route, and the matrix fails on any case left out.
 */
import "server-only";

import { type AuthzInternals, authzInternalsOf } from "./internals";

export type AuthorizationCase = {
  action: string;
  /** The Cedar resource type the case uses, such as "insights::DataSource". */
  resourceType: string;
  kind: "no-roles" | "role-in-other-app" | "allowed" | "other-org";
  expect: "allowed" | "not-found";
};

function casesFor(internals: AuthzInternals, modules?: string[]): AuthorizationCase[] {
  const { definition } = internals;
  const cases: AuthorizationCase[] = [];
  for (const action of definition.actions.values()) {
    if (modules && !modules.includes(action.module)) continue;
    const module = definition.modules.get(action.module);
    for (const typeName of action.resourceTypes) {
      const type = module?.resourceTypes.get(typeName);
      if (!type) continue;
      const base = { action: action.id, resourceType: type.cedarType };
      cases.push({ ...base, kind: "no-roles", expect: "not-found" });
      // Org-level resources have no App, so a role in another App can't be tried on them.
      if (type.cedarType !== "platform::Org") cases.push({ ...base, kind: "role-in-other-app", expect: "not-found" });
      cases.push({ ...base, kind: "allowed", expect: "allowed" });
      cases.push({ ...base, kind: "other-org", expect: "not-found" });
    }
  }
  return cases;
}

/** The cases a product must cover for every registered action (contracts/server-authz.md, "Testing helper"). */
export function authorizationMatrix(authz: object, input: { modules?: string[] } = {}): AuthorizationCase[] {
  return casesFor(authzInternalsOf(authz), input.modules);
}

/** A case's name, for test titles and for checking every case was run. */
export function caseName(entry: AuthorizationCase): string {
  return `${entry.action} on ${entry.resourceType}: ${entry.kind} → ${entry.expect}`;
}
