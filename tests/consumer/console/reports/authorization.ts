import { defineModuleAuthorization } from "@avrik-ai/core-platform/server";

export const reportsAuthorization = defineModuleAuthorization({
  id: "reports",
  version: "1.0.0",
  label: "Reports",
  resourceTypes: {
    Report: { label: "Report", description: "A saved report." },
    Exports: { label: "Exports", description: "Where the org's reports are exported.", scope: "org-or-app" },
  },
  actions: {
    "reports:report:read": {
      label: "View reports",
      description: "Open saved reports.",
      resourceType: "Report",
      level: "read",
    },
    "reports:report:delete": {
      label: "Delete reports",
      description: "Delete saved reports.",
      resourceType: "Report",
      level: "admin",
    },
    "reports:exports:manage": {
      label: "Manage exports",
      description: "Choose where the org's reports are exported.",
      resourceType: "Exports",
      level: "admin",
    },
  },
});
