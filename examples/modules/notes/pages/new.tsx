/** `notes/new`: the console checked `notes:note:create`; the server action authorizes the note itself again. */
import type { ModulePageProps } from "@avrik/core-platform/server";

import { createNoteAction } from "../actions";
import { listNotebooks } from "../data";
import { NoteForm } from "../views/note-form";

export default async function NewNotePage({ context }: ModulePageProps) {
  const notebooks = await listNotebooks(context);
  return (
    <NoteForm
      action={createNoteAction}
      appId={context.app.id}
      base={context.href("notes")}
      notebooks={notebooks.map((notebook) => ({ id: notebook.id, name: notebook.name }))}
    />
  );
}
