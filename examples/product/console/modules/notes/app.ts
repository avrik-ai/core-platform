/** How the notes module appears in Apps (feature 005's declaration, taken unchanged by defineModule): free, with a settings tab. */
import { defineAppModule } from "@avrik-ai/core-platform/server";
import { z } from "zod";

export const notesSettingsSchema = z.object({
  defaultNotebook: z.string().trim().min(1).max(100).describe("Default notebook"),
  retentionDays: z.number().int().min(1).max(3650).describe("Days to keep notes"),
});

export const notesApp = defineAppModule({
  id: "notes",
  label: "Notes",
  description: "Notebooks and notes, the example module.",
  settings: {
    label: "Notes",
    schema: notesSettingsSchema,
    defaults: { defaultNotebook: "General", retentionDays: 365 },
  },
});
