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
import { sealAuditLog, verifyAuditLog } from "../audit/segments";
import { ensureReady } from "../authz/access";
import { compareSemver } from "../authz/builtins";
import { authzInternalsOf } from "../authz/internals";
import { directoryInternalsOf } from "../directory/internals";
import { InstallationModeError, orgCreationWarning } from "../directory/org-mode";
import { unservedWarnings } from "../extensions/unserved";
import { describeError } from "../shared/log-error";
import { recordTamper } from "../trust/alerts";
import { publishHeads, seedFromAnchor } from "../trust/anchor";
import { collectInbox } from "../trust/inbox";
import { KeyUnavailableError } from "../trust/keys";
import { DEFAULT_PUBLISH_EXPIRY_SECONDS, publishForBackends } from "../trust/publish";
import { databaseRoleProblem } from "../trust/schema-guard";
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
    // The check couldn't run, usually because the database is down. In production the console doesn't start without
    // it: nothing checks again later, and someone who can make the check fail mustn't get a console that skipped it.
    if (process.env.NODE_ENV === "production") {
      throw new TrustNotReadyError(
        `[core-platform] Couldn't check the installation's protection, so the console isn't starting: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`,
      );
    }
    log.error("[core-platform] couldn't check the installation's protection at startup.", describeError(error));
    return;
  }
  // Heads kept outside the database count as seen, so an instance with no memory of its own still notices a database
  // put back from an older copy (trust/anchor.ts).
  try {
    const anchored = await seedFromAnchor(authz.db, await internals.trust.keys());
    if (anchored > 0) log.info(`[core-platform] trust: read ${anchored} counter(s) from the anchored heads.`);
  } catch (error) {
    log.error("[core-platform] couldn't read the anchored heads at startup.", describeError(error));
  }
  // A production console that runs as the tables' owner or a superuser says so once: the database's own guards then
  // hold only against mistakes.
  if (process.env.NODE_ENV === "production") {
    try {
      const problem = await databaseRoleProblem(authz.db as never);
      if (problem) log.warn(`[core-platform] database: ${problem}`);
    } catch (error) {
      log.error("[core-platform] couldn't check the console's database role at startup.", describeError(error));
    }
  }
  try {
    await ensureReady(authz);
  } catch (error) {
    log.error(
      "[core-platform] couldn't record the console's modules at startup; the first request retries.",
      describeError(error),
    );
    return;
  }
  // Background work, done by one instance at a time under an advisory lock (docs/security.md, docs/authz.md): the
  // audit log's chain over records a minute old, what backends read, and what they report.
  if (!process.env.VITEST && process.env.NEXT_PHASE !== "phase-production-build") startTimers(internals, log);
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
    log.error("[core-platform] couldn't record the installation's mode at startup.", describeError(error));
  }
  try {
    for (const warning of await unservedWarnings(authz.db, internals.extensions)) {
      log.warn(`[core-platform] ${warning}`);
    }
  } catch (error) {
    log.error("[core-platform] couldn't check sign-in requirements and provisioning at startup.", describeError(error));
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
    log.error("[core-platform] couldn't check the registry and addresses at startup.", describeError(error));
  }
}

function every(milliseconds: number, task: () => Promise<unknown>, failure: string, log: StartLog) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    task()
      .catch((error: unknown) => log.error(`[core-platform] ${failure}; the next run retries.`, describeError(error)))
      .finally(() => {
        running = false;
      });
  }, milliseconds);
  timer.unref?.();
}

function startTimers(internals: ConsoleInternals, log: StartLog) {
  const authz = authzInternalsOf(internals.authz);
  const expirySeconds = internals.trustOptions.publishExpirySeconds ?? DEFAULT_PUBLISH_EXPIRY_SECONDS;
  const publish = () =>
    internals.trust.keys().then((keys) => publishForBackends(authz.db, authz.definition, keys, { expirySeconds }));
  void publish().catch((error: unknown) =>
    log.error("[core-platform] couldn't publish for backends at startup; the next run retries.", describeError(error)),
  );
  // Changes reach backends within seconds; the manifest is re-signed at least every third of its lifetime.
  every(5_000, publish, "couldn't publish for backends", log);
  every(5_000, () => collectInbox(authz.db, authz), "couldn't collect what backends reported", log);
  every(
    15_000,
    () => internals.trust.keys().then((keys) => sealAuditLog(authz.db, keys)),
    "couldn't extend the audit log's chain",
    log,
  );
  // What the database holds now, signed and written outside it: to the log, the anchor file and the product's anchor.
  const heads = () =>
    internals.trust
      .keys()
      .then((keys) =>
        publishHeads(authz.db, keys, { anchor: internals.trustOptions.anchor, log: (line) => log.info(line) }),
      );
  void heads().catch((error: unknown) =>
    log.error("[core-platform] couldn't write the heads at startup; the next run retries.", describeError(error)),
  );
  every(HEADS_MS, heads, "couldn't write the heads", log);
  // The chain is checked as it grows, not only when an operator runs `audit verify`: every hour, what closed in the
  // last two. A problem is logged and raises a tamper alert, like a failed seal.
  every(
    AUDIT_CHECK_MS,
    async () => {
      const keys = await internals.trust.keys();
      const { problems } = await verifyAuditLog(authz.db, keys, {
        closedSince: new Date(Date.now() - 2 * AUDIT_CHECK_MS),
      });
      for (const problem of problems) {
        recordTamper(authz.db, {
          check: "audit-chain",
          table: "audit_log",
          stateKey: problem.scope,
          ...(problem.recordId ? { recordId: problem.recordId } : {}),
        });
      }
    },
    "couldn't check the audit log's chain",
    log,
  );
}

const AUDIT_CHECK_MS = 60 * 60_000;
const HEADS_MS = 5 * 60_000;
