/** `notes`: the notes in this App the person can read. The console checked `notes:note:read` before loading this. */
import type { ModulePageProps } from "@avrik/core-platform/server";

import { listNotebooks, listNotes } from "../data";
import { NotesTable } from "../views/notes-table";

const NEW_NOTE_PROBE = (appId: string) => ({ type: "notes::Note", id: "*", appId, attributes: {} });

export default async function NotesListPage({ context }: ModulePageProps) {
  const [notes, notebooks, canCreate] = await Promise.all([
    listNotes(context),
    listNotebooks(context),
    context.access.check("notes:note:create", NEW_NOTE_PROBE(context.app.id)),
  ]);
  const names = new Map(notebooks.map((notebook) => [notebook.id, notebook.name]));
  return (
    <NotesTable
      base={context.href("notes")}
      canCreate={canCreate}
      notes={notes.map((note) => ({
        id: note.id,
        title: note.title,
        notebook: names.get(note.notebookId) ?? "",
        visibility: note.visibility,
        createdAt: note.createdAt.toISOString().slice(0, 10),
      }))}
    />
  );
}
