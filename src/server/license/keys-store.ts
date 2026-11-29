/**
 * License keys (feature 009, US1, contracts/http.md and contracts/server.md): the org's key on License and modules,
 * the installation's key from the CLI, and what the screen shows. Every change is audited in its transaction, and a
 * key's text never goes in an audit record or a log line.
 */
import "server-only";

import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apps } from "../../db/schema/apps";
import { users } from "../../db/schema/identity";
import { licenses, moduleSeats } from "../../db/schema/license";
import { CorePlatformAdminError } from "../auth/admin";
import { type Access, accessContext, ensureReady, snapshotFor } from "../authz/access";
import { actorFor, requireAllowed } from "../authz/admin";
import type { AuditActor } from "../authz/audit";
import { actorOfIdentity, notFound, orgOfAccess, recordChange } from "../directory/common";
import { effectiveApps, effectiveSeats, type LicenseSource } from "./derive";
import { licensingForAuth } from "./internals";
import { acceptedKeys, type LicensePublicKey } from "./keys";
import { installationIdOf, orgLicensing } from "./org-licensing";
import { moduleRoleHolders } from "./shell";
import type { LicenseStage } from "./stage";
import { type LicenseRefusal, type VerifiedLicense, verifyKey } from "./verify";

export const MAX_KEY_LENGTH = 16_384;

/** What License and modules shows (contracts/http.md). Dates are ISO strings. */
export type LicenseView = {
  orgId: string;
  installationId: string;
  canAddKeys: boolean;
  plan: "pro" | "enterprise" | null;
  keys: {
    scope: "org" | "installation";
    licenseId: string;
    customer: string;
    edition: "pro" | "enterprise";
    startsAt: string;
    endsAt: string;
    test: boolean;
    invalid: null | { reason: string };
  }[];
  modules: {
    moduleId: string;
    label: string | null;
    installed: boolean;
    stage: LicenseStage;
    endsAt: string | null;
    nextStageAt: string | null;
    sources: LicenseSource[];
    seats: null | {
      limit: number;
      holders: {
        userId: string;
        name: string;
        email: string;
        assignedAt: string;
        overLimit: boolean;
        unused: boolean;
      }[];
      withoutSeat: { userId: string; name: string; email: string }[];
    };
    apps: null | { limit: number; used: number; overLimit: { appId: string; name: string }[] };
  }[];
};

const REFUSALS: Record<LicenseRefusal, string> = {
  malformed: "This isn't a valid license key. Check that you pasted all of it.",
  "unknown-signer":
    "This key wasn't signed by a key this product trusts, or it's a test key this console doesn't accept.",
  "invalid-signature": "This key has been changed since it was issued.",
  "wrong-scope": "This key is for another org or installation.",
  "not-yet-valid": "This key's license hasn't started yet.",
  ended: "This key's license has ended, including its read-only period.",
};

export function refusedKey(reason: LicenseRefusal): CorePlatformAdminError {
  return new CorePlatformAdminError("invalid", REFUSALS[reason], { reason, problems: [REFUSALS[reason]] });
}

const keysDisabled = () =>
  new CorePlatformAdminError("keys-disabled", "This console doesn't accept license keys. Licenses come from billing.");

/** Verifies a key for adding: the org's key must name the org, and the installation's key the installation. */
export async function verifyForAdding(
  token: string,
  scope: { org: string } | { installation: string },
  options: { keys?: LicensePublicKey[]; now?: Date } = {},
): Promise<VerifiedLicense> {
  if (token.length > MAX_KEY_LENGTH) throw refusedKey("malformed");
  const result = await verifyKey(token, { keys: options.keys ?? acceptedKeys(), scope, now: options.now });
  if (!result.ok) throw refusedKey(result.reason);
  const kindMatches = "org" in scope ? "org" in result.license.scope : "installation" in result.license.scope;
  if (!kindMatches) throw refusedKey("wrong-scope");
  return result.license;
}

/** The audit details of a key: never the key itself (data-model.md, "Audit actions"). */
function keyDetails(license: VerifiedLicense) {
  return {
    licenseId: license.licenseId,
    customer: license.customer,
    edition: license.edition,
    scope: "org" in license.scope ? "org" : "installation",
    modules: license.modules,
    startsAt: license.startsAt.toISOString(),
    endsAt: license.endsAt.toISOString(),
    ...(license.test ? { test: true } : {}),
  };
}

/** Adds or replaces a key in one transaction with its audit record. `orgId` null is the installation's key. */
async function storeKey(
  db: CorePlatformDatabase,
  input: { orgId: string | null; token: string; license: VerifiedLicense; actor: AuditActor; addedBy: string | null },
  source: "console" | "cli",
): Promise<"added" | "replaced"> {
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const where = input.orgId === null ? isNull(licenses.orgId) : eq(licenses.orgId, input.orgId);
    const [previous] = await t.select().from(licenses).where(where).for("update");
    if (previous) await t.delete(licenses).where(eq(licenses.id, previous.id));
    const { license } = input;
    const [row] = await t
      .insert(licenses)
      .values({
        orgId: input.orgId,
        key: input.token.trim(),
        licenseId: license.licenseId,
        customer: license.customer,
        edition: license.edition,
        startsAt: license.startsAt,
        endsAt: license.endsAt,
        claims: license.claims as unknown as Record<string, unknown>,
        addedBy: input.addedBy,
      })
      .returning({ id: licenses.id });
    const outcome = previous ? "replaced" : "added";
    await recordChange(t, {
      action: `license.${outcome}`,
      orgId: input.orgId,
      actor: input.actor,
      source,
      resourceType: "platform::License",
      ...(row ? { resourceId: row.id } : {}),
      details: {
        ...keyDetails(license),
        ...(previous ? { replaced: { licenseId: previous.licenseId, endsAt: previous.endsAt.toISOString() } } : {}),
      },
    });
    return outcome;
  });
}

async function deleteKey(
  db: CorePlatformDatabase,
  orgId: string | null,
  actor: AuditActor,
  source: "console" | "cli",
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const where = orgId === null ? isNull(licenses.orgId) : eq(licenses.orgId, orgId);
    const [row] = await t.delete(licenses).where(where).returning();
    if (!row) return false;
    await recordChange(t, {
      action: "license.removed",
      orgId,
      actor,
      source,
      resourceType: "platform::License",
      resourceId: row.id,
      details: {
        licenseId: row.licenseId,
        customer: row.customer,
        edition: row.edition,
        scope: orgId === null ? "installation" : "org",
        endsAt: row.endsAt.toISOString(),
      },
    });
    return true;
  });
}

function internalsOfAccess(access: Access) {
  return licensingForAuth(accessContext(access).internals.auth);
}

/** License and modules: the keys, the plan and each paid module's stage and limits. Needs `platform:license:manage`. */
export async function licenseView(access: Access, options: { now?: Date } = {}): Promise<LicenseView> {
  const internals = internalsOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:license:manage");
  return buildLicenseView(internals.directory.db, orgId, { ...options, canAddKeys: internals.keys, access });
}

export async function buildLicenseView(
  db: CorePlatformDatabase,
  orgId: string,
  options: { now?: Date; canAddKeys: boolean; access: Access },
): Promise<LicenseView> {
  const now = options.now ?? new Date();
  const directory = licensingForAuth(accessContext(options.access).internals.auth).directory;
  const installed = new Map([...directory.modules.values()].map((module) => [module.id, module]));
  const licensing = await orgLicensing(db, orgId, { installedModules: new Set(installed.keys()), now });
  const rows = await db
    .select()
    .from(licenses)
    .where(or(isNull(licenses.orgId), eq(licenses.orgId, orgId)));
  const rowFor = (scope: "org" | "installation") =>
    rows.find((row) => (row.orgId === null) === (scope === "installation"));

  const keys: LicenseView["keys"] = licensing.keys.map((stored) => {
    const row = rowFor(stored.scope);
    const license = stored.license;
    return {
      scope: stored.scope,
      licenseId: license?.licenseId ?? row?.licenseId ?? "",
      customer: license?.customer ?? row?.customer ?? "",
      edition: (license?.edition ?? row?.edition ?? "pro") as "pro" | "enterprise",
      startsAt: (license?.startsAt ?? row?.startsAt ?? now).toISOString(),
      endsAt: (license?.endsAt ?? row?.endsAt ?? now).toISOString(),
      test: license?.test ?? false,
      invalid: stored.invalid ? { reason: stored.invalid } : null,
    };
  });

  const authz = accessContext(options.access).internals;
  await ensureReady(authz);
  const snapshot = await snapshotFor(authz, orgId);
  const paidIds = [...installed.values()].filter((module) => module.licensed).map((module) => module.id);
  const ids = [...new Set([...paidIds, ...licensing.modules.keys()])].sort();
  const modules: LicenseView["modules"] = [];
  for (const moduleId of ids) {
    const derived = licensing.modules.get(moduleId);
    const info = installed.get(moduleId);
    const entry: LicenseView["modules"][number] = {
      moduleId,
      label: info?.label ?? null,
      installed: info !== undefined,
      stage: derived?.stage ?? "not-licensed",
      endsAt: derived?.endsAt?.toISOString() ?? null,
      nextStageAt: derived?.nextStageAt?.toISOString() ?? null,
      sources: derived?.sources ?? [],
      seats: null,
      apps: null,
    };
    if (derived?.limits.seats !== undefined) {
      const seatRows = await db
        .select({
          userId: moduleSeats.userId,
          assignedAt: moduleSeats.assignedAt,
          name: users.name,
          email: users.email,
        })
        .from(moduleSeats)
        .innerJoin(users, eq(users.id, moduleSeats.userId))
        .where(and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.moduleId, moduleId)));
      const { over } = effectiveSeats(seatRows, derived.limits.seats);
      const overSet = new Set(over);
      const holdersOfRoles = moduleRoleHolders(snapshot, moduleId);
      const seated = new Set(seatRows.map((row) => row.userId));
      const waiting = [...holdersOfRoles].filter((user) => !seated.has(user));
      const waitingRows = waiting.length
        ? await db
            .select({ userId: users.id, name: users.name, email: users.email })
            .from(users)
            .where(inArray(users.id, waiting))
            .orderBy(asc(users.name))
        : [];
      entry.seats = {
        limit: derived.limits.seats,
        holders: seatRows
          .sort((a, b) => a.assignedAt.getTime() - b.assignedAt.getTime() || a.userId.localeCompare(b.userId))
          .map((row) => ({
            userId: row.userId,
            name: row.name,
            email: row.email,
            assignedAt: row.assignedAt.toISOString(),
            overLimit: overSet.has(row.userId),
            unused: !holdersOfRoles.has(row.userId),
          })),
        withoutSeat: waitingRows,
      };
    }
    if (derived?.limits.apps !== undefined) {
      const appRows = await db
        .select({
          id: apps.id,
          name: apps.name,
          enabledModules: apps.enabledModules,
          modulesEnabledAt: apps.modulesEnabledAt,
          createdAt: apps.createdAt,
        })
        .from(apps)
        .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt)));
      const using = appRows.filter((row) => row.enabledModules.includes(moduleId));
      const { over } = effectiveApps(
        using.map((row) => ({
          appId: row.id,
          enabledAt: row.modulesEnabledAt?.[moduleId] ? new Date(row.modulesEnabledAt[moduleId]) : row.createdAt,
        })),
        derived.limits.apps,
      );
      entry.apps = {
        limit: derived.limits.apps,
        used: using.length,
        overLimit: over.map((appId) => ({ appId, name: using.find((row) => row.id === appId)?.name ?? appId })),
      };
    }
    modules.push(entry);
  }
  return {
    orgId,
    installationId: licensing.installationId,
    canAddKeys: options.canAddKeys,
    plan: licensing.plan,
    keys,
    modules,
  };
}

/** Adds or replaces the org's key (FR-005). Refused keys change nothing. */
export async function addLicenseKey(access: Access, input: { key: string }): Promise<LicenseView> {
  const internals = internalsOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:license:manage");
  if (!internals.keys) throw keysDisabled();
  const token = typeof input.key === "string" ? input.key.trim() : "";
  if (!token) throw refusedKey("malformed");
  const license = await verifyForAdding(token, { org: orgId });
  const person = access.identity.principal;
  await storeKey(
    internals.directory.db,
    {
      orgId,
      token,
      license,
      actor: actorOfIdentity(access.identity),
      addedBy: person.type === "user" ? person.userId : null,
    },
    "console",
  );
  return licenseView(access);
}

/** Removes the org's key only, never a grant or the installation key. */
export async function removeLicenseKey(access: Access): Promise<void> {
  const internals = internalsOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:license:manage");
  if (!internals.keys) throw keysDisabled();
  if (!(await deleteKey(internals.directory.db, orgId, actorOfIdentity(access.identity), "console"))) throw notFound();
}

/**
 * The license keys covering the current org (the org's and the installation's), for a paid module's own
 * `verifyLicense` (FR-040). Server-side only; needs no action, like reading the bundle's `licenseKeys`.
 */
export async function licenseKeysFor(access: Access): Promise<string[]> {
  const orgId = orgOfAccess(access);
  const db = accessContext(access).internals.db;
  const rows = await db
    .select({ key: licenses.key, orgId: licenses.orgId })
    .from(licenses)
    .where(or(isNull(licenses.orgId), eq(licenses.orgId, orgId)));
  return rows.sort((a, b) => Number(a.orgId === null) - Number(b.orgId === null)).map((row) => row.key);
}

export const CLI_ACTOR: AuditActor = { type: "system", label: "core-platform CLI" };

/** The installation's key, from the CLI (FR-006). */
export async function installInstallationKey(
  db: CorePlatformDatabase,
  token: string,
  options: { keys?: LicensePublicKey[]; now?: Date; actor?: AuditActor } = {},
) {
  const installationId = await installationIdOf(db);
  const license = await verifyForAdding(token.trim(), { installation: installationId }, options);
  const outcome = await storeKey(
    db,
    { orgId: null, token, license, actor: options.actor ?? CLI_ACTOR, addedBy: null },
    "cli",
  );
  return { outcome, license, installationId };
}

export async function removeInstallationKey(db: CorePlatformDatabase, options: { actor?: AuditActor } = {}) {
  return deleteKey(db, null, options.actor ?? CLI_ACTOR, "cli");
}
