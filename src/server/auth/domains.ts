/** Email domains and SSO requirements (FR-016), shared by the email-change rule here and the SSO enforcement in US6. */
import "server-only";

import { and, eq, isNotNull } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { orgDomains } from "../../db/schema/sso";

export function emailDomain(email: string): string {
  return (email.split("@").at(-1) ?? "").trim().toLowerCase();
}

/** The SSO-required, verified domain that this email belongs to, or null. */
export async function ssoRequiredDomain(db: CorePlatformDatabase, email: string) {
  const [row] = await db
    .select({ orgId: orgDomains.orgId, domain: orgDomains.domain })
    .from(orgDomains)
    .where(
      and(
        eq(orgDomains.domain, emailDomain(email)),
        eq(orgDomains.ssoRequired, true),
        isNotNull(orgDomains.verifiedAt),
      ),
    );
  return row ?? null;
}
