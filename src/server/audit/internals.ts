/**
 * State shared by feature 008's audit modules. Products only see the CorePlatformAudit object; these internals are
 * looked up from it.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { AuthEnvironment } from "../auth/internals";
import type { AuthzInternals, AuthzRoute } from "../authz/internals";
import type { DirectoryInternals } from "../directory/internals";

export type AuditInternals = {
  directory: DirectoryInternals;
  authz: AuthzInternals;
  db: CorePlatformDatabase;
  environment: AuthEnvironment;
  routes: AuthzRoute[];
  /** For tests: a lower export cap and retention batch size, and a forced retention cutoff in days. */
  limits: { exportRows: number; retentionBatch: number; forceCutoffDays: number | null };
};

const registry = new WeakMap<object, AuditInternals>();
const byAuth = new WeakMap<object, AuditInternals>();

export function registerAudit(audit: object, auth: object, internals: AuditInternals) {
  registry.set(audit, internals);
  byAuth.set(auth, internals);
}

export function auditInternalsOf(audit: object): AuditInternals {
  const internals = registry.get(audit);
  if (!internals) throw new Error("Pass the object that createCorePlatformAudit returned.");
  return internals;
}

export function auditInternalsForAuth(auth: object): AuditInternals | null {
  return byAuth.get(auth) ?? null;
}
