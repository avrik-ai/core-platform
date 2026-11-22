/**
 * A paid module's own license check (feature 009, contracts/server.md): verifyLicense with Avrik's keys only, from the
 * keys covering the current org. test-consumer type-checks it with the strict options products use.
 */
import "server-only";

import { type Access, type LicenseCheck, licenseKeysFor, verifyLicense } from "@avrik-ai/core-platform/server";

export async function reportsLicense(access: Access): Promise<LicenseCheck | null> {
  for (const key of await licenseKeysFor(access)) {
    const check = await verifyLicense(key, { module: "reports", orgId: access.identity.orgId ?? undefined });
    if (check.licensed) return check;
  }
  return null;
}
