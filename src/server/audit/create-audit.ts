/**
 * createCorePlatformAudit (specs/008-api-keys-audit-packaging/contracts/server.md, "Setup"): reading, exporting and
 * retaining the audit log that feature 004 writes. It registers this feature's routes on feature 003's apiHandler.
 * createConsole creates it for consoles.
 */
import "server-only";

import { MAX_AUDIT_EXPORT_ROWS } from "../../db/schema/constants";
import { mountRoutes } from "../api/mount";
import { internalsOf } from "../auth/internals";
import type { CorePlatformDirectory } from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type AuditInternals, registerAudit } from "./internals";
import { registerRoutes } from "./routes";

export type CorePlatformAudit = { directory: CorePlatformDirectory };

export const RETENTION_BATCH = 10_000;

export function createCorePlatformAudit(directory: CorePlatformDirectory): CorePlatformAudit {
  const directoryInternals = directoryInternalsOf(directory);
  const auth003 = internalsOf(directory.auth);
  const internals: AuditInternals = {
    directory: directoryInternals,
    authz: directoryInternals.authz,
    db: directoryInternals.db,
    environment: directoryInternals.environment,
    routes: [],
    limits: { exportRows: MAX_AUDIT_EXPORT_ROWS, retentionBatch: RETENTION_BATCH, forceCutoffDays: null },
  };
  const audit: CorePlatformAudit = { directory };
  registerAudit(audit, directory.auth, internals);
  registerRoutes(internals);
  mountRoutes(auth003.parts, {
    baseURL: auth003.environment.baseURL,
    groups: ["/audit"],
    routes: internals.routes,
    tag: "audit",
    label: "audit",
  });
  return audit;
}
