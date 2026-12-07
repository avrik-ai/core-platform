/**
 * What an org without a license sees on these Admin pages, where a product licenses the feature: the upgrade screen
 * while the org uses none of it, and the page read-only once it has a connection, a domain or a SCIM token that isn't
 * revoked, so admins can still see and remove them.
 */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { scimTokens } from "../../../db/schema/scim";
import { orgDomains, ssoProviders } from "../../../db/schema/sso";
import { services } from "../services";

/** Whether the org has a connection, a domain or a working SCIM token. */
export async function settingsInUse(orgId: string): Promise<boolean> {
  const { db } = services();
  const [connection] = await db
    .select({ id: ssoProviders.id })
    .from(ssoProviders)
    .where(eq(ssoProviders.organizationId, orgId))
    .limit(1);
  if (connection) return true;
  const [domain] = await db.select({ id: orgDomains.id }).from(orgDomains).where(eq(orgDomains.orgId, orgId)).limit(1);
  if (domain) return true;
  const [token] = await db
    .select({ id: scimTokens.id })
    .from(scimTokens)
    .where(and(eq(scimTokens.orgId, orgId), isNull(scimTokens.revokedAt)))
    .limit(1);
  return Boolean(token);
}

/** `unlicensed` for the Admin pages. */
export async function unlicensedView({ orgId }: { orgId: string }): Promise<"read-only" | "upgrade"> {
  return (await settingsInUse(orgId)) ? "read-only" : "upgrade";
}
