/**
 * The console's startup hook (feature 007, research R12), called from the product's instrumentation.ts. It records the
 * console's modules and their versions in the module registry, through feature 004's sync, which never removes another
 * console's modules and never replaces a newer version. That records declarations: it isn't a migration or a seed
 * (constitution Principle VII). With the database down, it logs and returns; the first authorization retries.
 */
import "server-only";

import { and, inArray, isNull } from "drizzle-orm";

import { apps } from "../../db/schema/apps";
import { orgs } from "../../db/schema/identity";
import { moduleRegistry } from "../../db/schema/modules";
import { ensureReady } from "../authz/access";
import { compareSemver } from "../authz/builtins";
import { authzInternalsOf } from "../authz/internals";
import type { ConsoleInternals } from "./internals";

export type StartLog = Pick<Console, "warn" | "error">;

export async function startConsole(internals: ConsoleInternals, log: StartLog = console): Promise<void> {
  const authz = authzInternalsOf(internals.authz);
  try {
    await ensureReady(authz);
  } catch (error) {
    log.error("[core-platform] couldn't record the console's modules at startup; the first request retries.", error);
    return;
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
