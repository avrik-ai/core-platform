/**
 * An org's licensing, read from the database and derived (feature 009, research R4 and R6): its key, the installation
 * key and its billing grants. Keys are verified again with the keys this process accepts, so a test-signed key stops
 * counting on a production build (FR-004). The authorization snapshot, `entitledModules()` and the License and
 * modules screen all use this, so they can't disagree.
 */
import "server-only";

import { eq, isNull, or } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { entitlements } from "../../db/schema/apps";
import { installation, licenses } from "../../db/schema/license";
import { type DerivedLicensing, deriveEntitlements, type GrantInput, type KeyInput } from "./derive";
import { acceptedKeys, type LicensePublicKey } from "./keys";
import { type VerifiedLicense, verifyKey } from "./verify";

export type StoredKey = {
  scope: "org" | "installation";
  key: string;
  /** The verified license, also for a key that has ended. */
  license: VerifiedLicense | null;
  invalid: string | null;
};

export type OrgLicensing = DerivedLicensing & { installationId: string; keys: StoredKey[] };

export type GrantRow = {
  moduleId: string;
  expiresAt: Date | null;
  limits: { seats?: number | undefined; apps?: number | undefined };
  graceDays: number | null;
  readOnlyDays: number | null;
};

export async function installationIdOf(db: CorePlatformDatabase): Promise<string> {
  const [row] = await db.select({ id: installation.id }).from(installation).limit(1);
  if (!row) throw new Error("The installation row is missing. Run the platform migrations.");
  return row.id;
}

export async function grantRows(db: CorePlatformDatabase, orgId: string): Promise<GrantRow[]> {
  return db
    .select({
      moduleId: entitlements.moduleId,
      expiresAt: entitlements.expiresAt,
      limits: entitlements.limits,
      graceDays: entitlements.graceDays,
      readOnlyDays: entitlements.readOnlyDays,
    })
    .from(entitlements)
    .where(eq(entitlements.orgId, orgId));
}

/** Verifies the org's key and the installation key for this org. */
export async function verifiedKeys(
  db: CorePlatformDatabase,
  orgId: string,
  options: { keys?: LicensePublicKey[] | undefined; now?: Date | undefined; installationId?: string | undefined } = {},
): Promise<{ installationId: string; keys: StoredKey[]; inputs: KeyInput[] }> {
  const now = options.now ?? new Date();
  const installationId = options.installationId ?? (await installationIdOf(db));
  const rows = await db
    .select({ orgId: licenses.orgId, key: licenses.key })
    .from(licenses)
    .where(or(eq(licenses.orgId, orgId), isNull(licenses.orgId)));
  const accepted = options.keys ?? acceptedKeys();
  const keys: StoredKey[] = [];
  const inputs: KeyInput[] = [];
  for (const row of rows.sort((a, b) => Number(a.orgId === null) - Number(b.orgId === null))) {
    const scope = row.orgId === null ? "installation" : "org";
    let result = await verifyKey(row.key, {
      keys: accepted,
      scope: scope === "org" ? { org: orgId } : { installation: installationId },
      now,
    });
    // An org's key must be org-scoped, and the installation's key installation-scoped.
    const license = result.ok ? result.license : result.license;
    if (license && (scope === "org" ? !("org" in license.scope) : !("installation" in license.scope)))
      result = { ok: false, reason: "wrong-scope" };
    inputs.push({ scope, result });
    keys.push({
      scope,
      key: row.key,
      license: result.ok ? result.license : (result.license ?? null),
      invalid: result.ok || result.reason === "ended" ? null : result.reason,
    });
  }
  return { installationId, keys, inputs };
}

export async function orgLicensing(
  db: CorePlatformDatabase,
  orgId: string,
  options: {
    grants?: GrantRow[] | undefined;
    installedModules?: ReadonlySet<string> | undefined;
    keys?: LicensePublicKey[] | undefined;
    now?: Date | undefined;
  } = {},
): Promise<OrgLicensing> {
  const now = options.now ?? new Date();
  const grants = options.grants ?? (await grantRows(db, orgId));
  const verified = await verifiedKeys(db, orgId, { keys: options.keys, now });
  const derived = deriveEntitlements({
    keys: verified.inputs,
    grants: grants.map(
      (grant): GrantInput => ({
        moduleId: grant.moduleId,
        limits: grant.limits ?? {},
        endsAt: grant.expiresAt,
        graceDays: grant.graceDays,
        readOnlyDays: grant.readOnlyDays,
      }),
    ),
    installedModules: options.installedModules,
    now,
  });
  return { ...derived, installationId: verified.installationId, keys: verified.keys };
}

/** A module's license stage for the org now (feature 009), for the directory's enablement and settings checks. */
export async function moduleStage(db: CorePlatformDatabase, orgId: string, moduleId: string, now: Date = new Date()) {
  return (await orgLicensing(db, orgId, { now })).modules.get(moduleId)?.stage ?? "not-licensed";
}
