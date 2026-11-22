/**
 * A product's authorization setup (004 contracts/server-authz.md). test-consumer type-checks it and builds an app that
 * mounts it, with @cedar-policy/cedar-wasm installed and listed in serverExternalPackages.
 */
import "server-only";

import {
  authorizeRequest,
  createCorePlatformAuthz,
  defineModuleAuthorization,
  requireAccess,
} from "@avrik-ai/core-platform/server";

import { auth } from "./auth";

export const consumerAuthorization = defineModuleAuthorization({
  id: "consumer",
  version: "1.0.0",
  label: "Consumer",
  resourceTypes: { Report: { label: "Report", description: "A saved report." } },
  actions: {
    "consumer:report:read": {
      label: "View reports",
      description: "Open reports.",
      resourceType: "Report",
      level: "read",
    },
    "consumer:report:delete": {
      label: "Delete reports",
      description: "Delete a report.",
      resourceType: "Report",
      level: "admin",
    },
  },
});

export const authz = createCorePlatformAuthz(auth, { modules: [consumerAuthorization] });

const report = (id: string, appId: string) => ({ type: "consumer::Report", id, appId });

export async function reportPage(id: string, appId: string): Promise<boolean> {
  const access = await requireAccess(authz, { action: "consumer:report:read", resource: report(id, appId), appId });
  return access.check("consumer:report:delete", report(id, appId));
}

export async function deleteReport(request: Request, id: string, appId: string): Promise<Response> {
  const result = await authorizeRequest(authz, request, "consumer:report:delete", async () => report(id, appId), {
    appId,
  });
  return result instanceof Response ? result : new Response(null, { status: 204 });
}
