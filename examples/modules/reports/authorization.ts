/** The reports module's authorization: a small paid module, for the entitlement gate (feature 007, research R16). */
import { defineModuleAuthorization } from "@avrik/core-platform/server";

export const reportsAuthorization = defineModuleAuthorization({
  id: "reports",
  version: "1.0.0",
  label: "Reports",
  resourceTypes: {
    Report: { label: "Report", description: "A report about an App.", scope: "org-or-app", tags: false },
  },
  actions: {
    "reports:report:read": {
      label: "View reports",
      description: "Open reports.",
      resourceType: "Report",
      level: "read",
    },
  },
});
