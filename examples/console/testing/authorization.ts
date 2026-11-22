/** A test-only module for the console end-to-end tests (tasks.md T054): pages that fail and load slowly on purpose. */
import { defineModuleAuthorization } from "@avrik-ai/core-platform/server";

export const testingAuthorization = defineModuleAuthorization({
  id: "testing",
  version: "1.0.0",
  label: "Testing",
  resourceTypes: { Page: { label: "Page", description: "A test page." } },
  actions: {
    "testing:page:read": {
      label: "Open test pages",
      description: "Open test pages.",
      resourceType: "Page",
      level: "read",
    },
  },
});
