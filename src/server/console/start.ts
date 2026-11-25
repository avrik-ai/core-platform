/**
 * The console's startup hook (feature 007, research R12), called from the product's instrumentation.ts. It records the
 * console's modules and their versions in the module registry, through feature 004's sync, which never removes another
 * console's modules and never replaces a newer version. That records declarations: it isn't a migration or a seed
 * (constitution Principle VII). With the database down, it logs and returns; the first authorization retries.
 *
 * Feature 013: it also records the installation's mode in installation_settings, for the operator CLI, and logs it.
 */
import "server-only";

import { and, inArray, isNull, sql } from "drizzle-orm";

import { apps } from "../../db/schema/apps";
import { orgs } from "../../db/schema/identity";
import { installationSettings } from "../../db/schema/keys";
import { moduleRegistry } from "../../db/schema/modules";
import { sealAuditLog } from "../audit/segments";
import { ensureReady } from "../authz/access";
import { compareSemver } from "../authz/builtins";
import { authzInternalsOf } from "../authz/internals";
import { directoryInternalsOf } from "../directory/internals";
import { InstallationModeError, orgCreationWarning } from "../directory/org-mode";
import { KeyUnavailableError } from "../trust/keys";
import { assertTrustReady, TrustNotReadyError } from "../trust/upgrade";
import type { ConsoleInternals } from "./internals";

export type StartLog = Pick<Console, "info" | "warn" | "error">;

export async function startConsole(internals: ConsoleInternals, log: StartLog = console): Promise<void> {
  const authz = authzInternalsOf(internals.authz);
  // The installation key loads, it's this installation's, and the installation is protected (docs/security.md).
  // Unlike the steps below, this can't wait for a later request: a console that can't seal mustn't serve.
  try {
    await assertTrustReady(authz.db, internals.trust, { log: (line) => log.info(`[core-platform] trust: ${line}`) });
  } catch (error) {
    if (error instanceof TrustNotReadyError || error instanceof KeyUnavailableError) throw error;
    // The database is down: every read is checked against its seal anyway, so nothing unchecked is served.
    log.error(
      "[core-platform] couldn't check the installation's protection at startup; the first request retries.",
      error,
    );
    return;
  }
  try {
    await ensureReady(authz);
  } catch (error) {
    log.error("[core-platform] couldn't record the console's modules at startup; the first request retries.", error);
    return;
  }
  // The audit log's chain: one instance at a time closes segments over records a minute old (docs/security.md).
  if (!process.env.VITEST) {
    const sealer = setInterval(() => {
      void internals.trust
        .keys()
        .then((keys) => sealAuditLog(authz.db, keys))
        .catch((error: unknown) =>
          log.error("[core-platform] couldn't extend the audit log's chain; the next run retries.", error),
        );
    }, 15_000);
    sealer.unref?.();
  }
  const mode = internals.orgMode;
  if (mode === "single") {
    // Feature 013 (FR-003, research R2): a single-org installation has one org; refusing here can't be bypassed.
    const [row] = await authz.db.select({ count: sql<number>`count(*)::int` }).from(orgs).where(isNull(orgs.removedAt));
    const count = row?.count ?? 0;
    if (count > 1) {
      throw new InstallationModeError(
        `[core-platform] This installation has ${count} orgs; a single-org installation has one. Set directory.orgs.mode (or CORE_PLATFORM_ORG_MODE) to "multi", or remove orgs with \`core-platform org …\`.`,
      );
    }
  }
  log.info(`[core-platform] ${mode}-org installation.`);
  const ignored = orgCreationWarning(mode, directoryInternalsOf(internals.directory).allowCreationRequested);
  if (ignored) log.warn(ignored);
  try {
    const now = new Date();
    await authz.db
      .insert(installationSettings)
      .values({ id: true, orgMode: mode, orgModeRecordedAt: now })
      .onConflictDoUpdate({ target: installationSettings.id, set: { orgMode: mode, orgModeRecordedAt: now } });
  } catch (error) {
    log.error("[core-platform] couldn't record the installation's mode at startup.", error);
  }
  try {
    const registered = await authz.db.select().from(moduleRegistry);
    for (const module of internals.modules) {
      const row = registered.find((entry) => entry.moduleId === module.id);
      if (row && compareSemver(row.version, module.version) > 0) {
        log.warn(
          `[core-platform] module "${module.id}" is ${module.version} here, but another console registered ${row.version}; the newer record is kept.`,
        );
      }
    }
    const orgSlugs = internals.reservedSlugs.org;
    const appSlugs = internals.reservedSlugs.app;
    const shadowedOrgs = await authz.db
      .select({ slug: orgs.slug })
      .from(orgs)
      .where(and(inArray(orgs.slug, orgSlugs), isNull(orgs.removedAt)));
    for (const org of shadowedOrgs) {
      log.warn(
        `[core-platform] the org address "${org.slug}" is reserved by the console, so the org can't be reached. Rename it.`,
      );
    }
    const shadowedApps = await authz.db
      .select({ slug: apps.slug })
      .from(apps)
      .where(and(inArray(apps.slug, appSlugs), isNull(apps.removedAt)));
    for (const app of shadowedApps) {
      log.warn(
        `[core-platform] an App's address "${app.slug}" is reserved by the console, so it can't be reached. Rename it.`,
      );
    }
  } catch (error) {
    log.error("[core-platform] couldn't check the registry and addresses at startup.", error);
  }
}
