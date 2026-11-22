/**
 * The notes module's authorization (feature 004's declaration, taken unchanged by defineModule). Built-in Viewer,
 * Editor, Admin and Owner roles come from each action's level (004 research R7).
 */
import { defineModuleAuthorization } from "@avrik-ai/core-platform/server";

export const notesAuthorization = defineModuleAuthorization({
  id: "notes",
  version: "1.0.0",
  label: "Notes",
  resourceTypes: {
    Notebook: { label: "Notebook", description: "A group of notes in an App." },
    Note: {
      label: "Note",
      description: "A note in a notebook.",
      attributes: {
        visibility: {
          label: "Visibility",
          description: "Who the note is meant for.",
          values: [
            { value: "private", label: "Private" },
            { value: "shared", label: "Shared" },
          ],
        },
      },
    },
    // Org-level, so the module's Admin item has something to check at the org (research R7).
    Retention: { label: "Retention", description: "How long the org keeps notes.", scope: "org-or-app", tags: false },
  },
  actions: {
    "notes:notebook:read": {
      label: "View notebooks",
      description: "Open and list notebooks.",
      resourceType: "Notebook",
      level: "read",
    },
    "notes:note:read": {
      label: "View notes",
      description: "Open and list notes.",
      resourceType: "Note",
      level: "read",
    },
    "notes:note:create": { label: "Write notes", description: "Add notes.", resourceType: "Note", level: "write" },
    "notes:note:update": { label: "Edit notes", description: "Change notes.", resourceType: "Note", level: "write" },
    "notes:note:delete": { label: "Delete notes", description: "Remove notes.", resourceType: "Note", level: "admin" },
    "notes:retention:manage": {
      label: "Manage retention",
      description: "Choose how long the org keeps notes.",
      resourceType: "Retention",
      level: "admin",
    },
  },
  // Feature 011: what the module records in the audit log, beside the decisions the platform records for it.
  events: {
    "notes:note:export": {
      label: "Note exported",
      description: "A note's text was downloaded.",
      resourceType: "Note",
    },
  },
  groups: {
    "notes:read-all": {
      label: "Read everything",
      description: "View notebooks and notes.",
      actions: ["notes:notebook:read", "notes:note:read"],
    },
  },
});
