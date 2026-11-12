/**
 * The console's security screens (feature 007, research R15) act through feature 003's internal functions, which the
 * operator CLI also uses, so the CLI and the screens behave the same (FR-033b). This builds their AdminContext for the
 * person acting, after authorizing.
 */
import "server-only";

import type { AdminContext } from "../auth/admin";
import { internalsOf } from "../auth/internals";
import { type Access, accessContext } from "../authz/access";
import { actorFor, requireAllowed } from "../authz/admin";

export type SecurityOptions = {
  /** For tests: looks up DNS TXT records, as feature 003's AdminContext allows. */
  resolveTxt?: (name: string) => Promise<string[][]>;
};

/** Authorizes `action` at the org, then returns the org id and an AdminContext acting as the person. */
export async function authorizedContext(
  access: Access,
  action: "platform:org:manage" | "platform:sso:manage",
  options: SecurityOptions = {},
): Promise<{ orgId: string; context: AdminContext }> {
  await requireAllowed(actorFor(access), action);
  const orgId = access.identity.orgId as string;
  const { internals } = accessContext(access);
  const environment = internalsOf(internals.auth).environment;
  const principal = access.identity.principal;
  return {
    orgId,
    context: {
      db: internals.db,
      baseURL: environment.baseURL,
      source: "auth",
      actor:
        principal.type === "user"
          ? { type: "user", id: principal.userId, label: principal.email }
          : { type: "system", label: principal.name },
      trustedOrigins: environment.trustedOrigins,
      ...(options.resolveTxt ? { resolveTxt: options.resolveTxt } : {}),
    },
  };
}

/**
 * Runs feature 003's change and its audit record in one transaction, so a failed audit write leaves nothing changed
 * (constitution: every change is audited with it). 003's functions write both through the context's database; the CLI
 * calls them directly, and the screens' routes call them through this.
 */
export function atomically<T>(context: AdminContext, change: (context: AdminContext) => Promise<T>): Promise<T> {
  return context.db.transaction((tx) => change({ ...context, db: tx as unknown as AdminContext["db"] }));
}
