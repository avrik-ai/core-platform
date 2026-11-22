/**
 * The notes module's manifest (feature 007, contracts/console.md): feature 004's and 005's declarations unchanged,
 * plus everything the console shell shows. Pages load lazily, so opening one loads no other module's pages.
 */
import { defineModule } from "@avrik-ai/core-platform/platform";
import { NotebookPen, NotebookTabs, StickyNote } from "lucide-react";

import { notesApp } from "./app";
import { notesAuthorization } from "./authorization";
import { NOTES_ACCENT } from "./brand";
import { NotesSettingsTab } from "./views/settings-tab";

export const notesModule = defineModule({
  authorization: notesAuthorization,
  app: notesApp,
  icon: NotebookPen,
  accent: NOTES_ACCENT,
  nav: [
    { label: "Notes", icon: StickyNote, page: "notes", action: "notes:note:read" },
    { label: "Notebooks", icon: NotebookTabs, page: "notebooks", action: "notes:notebook:read" },
  ],
  pages: {
    notes: { action: "notes:note:read", load: () => import("./pages/list") },
    "notes/new": { action: "notes:note:create", load: () => import("./pages/new"), title: "New note" },
    "notes/[id]": {
      action: "notes:note:read",
      load: () => import("./pages/detail"),
      title: async (props) => (await import("./pages/detail")).noteTitle(props),
    },
    notebooks: { action: "notes:notebook:read", load: () => import("./pages/notebooks") },
  },
  dashboard: { action: "notes:note:read", label: "Notes", load: () => import("./pages/dashboard") },
  admin: [
    {
      label: "Retention",
      path: "retention",
      action: "notes:retention:manage",
      load: () => import("./pages/retention"),
    },
  ],
  settingsTab: NotesSettingsTab,
});
