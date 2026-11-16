/**
 * The security screens' HTTP routes (feature 007, contracts/http.md), on feature 003's apiHandler under /org, like
 * feature 005's. Every one needs a caller in the current org and answers not found without the action (the functions
 * authorize first). Each carries its API description (feature 008, research R8).
 */
import "server-only";

import type { RouteApi } from "../api/describe";
import type { AuthzRoute } from "../authz/internals";
import type { DirectoryInternals } from "../directory/internals";
import { json, orgRoute } from "../directory/route-helpers";
import { orgTenantSchema, READ_ERRORS } from "./api-schemas";
import { orgTenant } from "./tenant";

/** Every route here is in the security group, whichever group serves it. */
const security = (api: Omit<RouteApi, "tags" | "auth">): RouteApi => ({ tags: ["security"], auth: "any", ...api });

export function securityRoutes(internals: DirectoryInternals): AuthzRoute[] {
  return [
    orgRoute(
      internals,
      "GET",
      "/org/tenant",
      async ({ access }) => json(await orgTenant(access)),
      security({
        summary: "The org's details and Org Owners",
        responses: { 200: orgTenantSchema },
        errors: READ_ERRORS,
      }),
    ),
  ];
}
