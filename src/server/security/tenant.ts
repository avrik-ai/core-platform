/** The org tenant view (feature 007, FR-033): details and Org Owners, with platform:org:manage. */
import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { roleAssignments } from "../../db/schema/access";
import { orgs, users } from "../../db/schema/identity";
import { CorePlatformAdminError } from "../auth/admin";
import type { Access } from "../authz/access";
import { ORG_OWNER_ROLE } from "../authz/grants";
import { authorizedContext } from "./context";

export type OrgTenant = {
  id: string;
  name: string;
  slug: string;
  edition: string;
  createdAt: string;
  owners: { userId: string; name: string; email: string }[];
};

export async function orgTenant(access: Access): Promise<OrgTenant> {
  const { orgId, context } = await authorizedContext(access, "platform:org:manage");
  const [org] = await context.db
    .select()
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)));
  if (!org) throw new CorePlatformAdminError("not-found", "Not found");
  const owners = await context.db
    .selectDistinct({ userId: users.id, name: users.name, email: users.email })
    .from(roleAssignments)
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.roleId, ORG_OWNER_ROLE()),
        isNull(roleAssignments.appId),
        isNull(users.removedAt),
      ),
    )
    .orderBy(asc(users.name));
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    edition: org.edition,
    createdAt: org.createdAt.toISOString(),
    owners,
  };
}
