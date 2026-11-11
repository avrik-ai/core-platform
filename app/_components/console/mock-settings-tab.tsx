"use client";

import { NotesSettingsTab } from "../../../examples/modules/notes/views/settings-tab";
import { notesSettings } from "../../_data/console";

/** The Notes module's App settings tab, saving nowhere: the playground has no server (FR-035). */
export function MockNotesSettingsTab() {
  return <NotesSettingsTab values={notesSettings} canEdit save={async () => ({ ok: true })} />;
}
