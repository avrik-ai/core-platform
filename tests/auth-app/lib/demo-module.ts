/**
 * The sample module (004 task T014): what a product module declares for authorization. The test app, the
 * authorization tests and the shared fixtures all use it.
 */
import { defineAppModule, defineModuleAuthorization } from "@avrik-ai/core-platform/server";
import { z } from "zod";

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
    // The demo module's view of the cloud accounts available in an App (feature 006, task T015).
    CloudAccount: { label: "Cloud account", description: "A cloud account the demo deploys to.", tags: false },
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
    "demo:cloudaccount:deploy": {
      label: "Deploy to cloud accounts",
      description: "Use a cloud account available in the App to deploy.",
      resourceType: "CloudAccount",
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

/** How the demo module appears in Apps (005 task T013): free, with a settings tab, and using cloud accounts (006). */
export const demoApp = defineAppModule({
  id: "demo",
  label: "Demo",
  description: "Sample projects and documents.",
  settings: {
    label: "Demo",
    schema: z.object({
      defaultEnvironment: z.enum(["sandbox", "production"]).describe("Default environment"),
      maxProjects: z.number().int().min(1).max(1000).describe("Most projects"),
      notes: z.string().max(500).optional().describe("Notes"),
    }),
    defaults: { defaultEnvironment: "sandbox", maxProjects: 50 },
  },
  cloud: {
    resourceType: "CloudAccount",
    aws: {
      permissions: [
        {
          actions: ["cloudformation:CreateStack", "cloudformation:DescribeStacks"],
          label: "Deploy CloudFormation stacks",
          description: "Create stacks and read their status.",
        },
      ],
    },
  },
});

/** A paid module with no entitlement by default, to test the entitlement gate (FR-018). */
export const paidModule = defineModuleAuthorization({
  id: "paid",
  version: "1.0.0",
  label: "Paid",
  resourceTypes: { Report: { label: "Report", description: "A paid report." } },
  actions: {
    "paid:report:read": { label: "View reports", description: "Open reports.", resourceType: "Report", level: "read" },
  },
});

export const paidApp = defineAppModule({
  id: "paid",
  label: "Paid",
  description: "A licensed module.",
  license: { required: true },
});
