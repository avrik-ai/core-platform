/** The status module's authorization: the third, tiny example module (feature 007, research R16). */
import { defineModuleAuthorization } from "@avrik-ai/core-platform/server";

export const statusAuthorization = defineModuleAuthorization({
  id: "status",
  version: "1.0.0",
  label: "Status",
  resourceTypes: { Health: { label: "Health", description: "An App's health." } },
  actions: {
    "status:health:read": {
      label: "View status",
      description: "See how an App is doing.",
      resourceType: "Health",
      level: "read",
    },
  },
});
