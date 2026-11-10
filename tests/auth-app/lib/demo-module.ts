/**
 * The sample module (004 task T014): what a product module declares for authorization. The test app, the
 * authorization tests and the shared fixtures all use it.
 */
import { defineModuleAuthorization } from "@avrik/core-platform/server";

export const demoModule = defineModuleAuthorization({
  id: "demo",
  version: "1.0.0",
  label: "Demo",
  resourceTypes: {
    Project: {
      label: "Project",
      description: "A demo project.",
      attributes: {
        environment: {
          label: "Environment",
          description: "Where the project runs.",
          values: [
            { value: "sandbox", label: "Sandbox" },
            { value: "production", label: "Production" },
          ],
        },
      },
    },
    Document: { label: "Document", description: "A document in a project." },
  },
  actions: {
    "demo:project:read": {
      label: "View projects",
      description: "Open and list projects.",
      resourceType: "Project",
      level: "read",
    },
    "demo:project:update": {
      label: "Edit projects",
      description: "Change a project.",
      resourceType: "Project",
      level: "write",
    },
    "demo:project:delete": {
      label: "Delete projects",
      description: "Delete a project.",
      resourceType: "Project",
      level: "admin",
    },
    "demo:document:read": {
      label: "View documents",
      description: "Open and list documents.",
      resourceType: "Document",
      level: "read",
    },
    "demo:document:delete": {
      label: "Delete documents",
      description: "Delete a document.",
      resourceType: "Document",
      level: "write",
    },
  },
  groups: {
    "demo:read-all": {
      label: "Read everything",
      description: "View projects and documents.",
      actions: ["demo:project:read", "demo:document:read"],
    },
  },
});
