/**
 * The org's email domains (feature 007, FR-033, contracts/http.md "Domains"), authorized with platform:org:manage.
 * Lockout refusals (FR-034a): a domain that requires single sign-on can't be removed.
 */
import "server-only";

import { and, eq } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { orgDomains } from "../../db/schema/sso";
import {
  addOrgDomain,
  CorePlatformAdminError,
  removeOrgDomain,
  verificationRecordName,
  verifyOrgDomain,
} from "../auth/admin";
import type { Access } from "../authz/access";
import { atomically, authorizedContext, type SecurityOptions } from "./context";

export type OrgDomainRow = {
  domain: string;
  verifiedAt: string | null;
  ssoRequired: boolean;
  /** The DNS TXT record that proves ownership. */
  record: { name: string; value: string };
};

const toRow = (row: typeof orgDomains.$inferSelect): OrgDomainRow => ({
  domain: row.domain,
  verifiedAt: row.verifiedAt?.toISOString() ?? null,
  ssoRequired: row.ssoRequired,
  record: { name: verificationRecordName(row.domain), value: row.verificationToken },
});

export async function listOrgDomains(access: Access): Promise<OrgDomainRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:org:manage");
  const rows = await context.db.select().from(orgDomains).where(eq(orgDomains.orgId, orgId)).orderBy(orgDomains.domain);
  return rows.map(toRow);
}

/** Lists the org's domains for the single sign-on screen, read-only (FR-033a). */
export async function listDomainsForSso(access: Access): Promise<OrgDomainRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const rows = await context.db.select().from(orgDomains).where(eq(orgDomains.orgId, orgId)).orderBy(orgDomains.domain);
  return rows.map(toRow);
}

export async function addDomain(access: Access, input: { domain: string }): Promise<OrgDomainRow> {
  const { orgId, context } = await authorizedContext(access, "platform:org:manage");
  await atomically(context, (tx) => addOrgDomain(tx, { orgId, domain: input.domain }));
  return domainRow(context.db, orgId, input.domain);
}

/** Checks the DNS record now. Not found yet is `invalid`, with what to create. */
export async function verifyDomain(
  access: Access,
  input: { domain: string },
  options: SecurityOptions = {},
): Promise<OrgDomainRow> {
  const { orgId, context } = await authorizedContext(access, "platform:org:manage", options);
  const result = await atomically(context, (tx) => verifyOrgDomain(tx, { orgId, domain: input.domain }));
  if (result === "not-found") {
    throw new CorePlatformAdminError(
      "invalid",
      `The DNS record ${verificationRecordName(input.domain.trim().toLowerCase())} wasn't found yet. Create it, wait a few minutes, then try again.`,
    );
  }
  return domainRow(context.db, orgId, input.domain);
}

export async function removeDomain(access: Access, input: { domain: string }): Promise<void> {
  const { orgId, context } = await authorizedContext(access, "platform:org:manage");
  const domain = input.domain.trim().toLowerCase();
  const [row] = await context.db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (!row) throw new CorePlatformAdminError("not-found", "Not found");
  if (row.ssoRequired) {
    throw new CorePlatformAdminError(
      "lockout",
      "Single sign-on is required for this domain. Stop requiring it first, so people with this domain can still sign in.",
    );
  }
  const result = await atomically(context, (tx) => removeOrgDomain(tx, { orgId, domain }));
  if (result === "not-found") throw new CorePlatformAdminError("not-found", "Not found");
  if (result === "in-use") {
    throw new CorePlatformAdminError(
      "invalid",
      "A single sign-on connection uses this domain. Remove it from the connection first.",
    );
  }
}

async function domainRow(db: CorePlatformDatabase, orgId: string, domain: string) {
  const [row] = await db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain.trim().toLowerCase())));
  if (!row) throw new CorePlatformAdminError("not-found", "Not found");
  return toRow(row);
}
