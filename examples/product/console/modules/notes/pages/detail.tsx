/** `notes/[id]`: one note, authorized on the note itself, so a note the person can't read is not found. */
import type { ModulePageProps } from "@avrik-ai/core-platform/server";

import { getNote, listNotebooks } from "../data";
import { NoteDetail } from "../views/lazy";

export async function noteTitle({ context, params }: ModulePageProps) {
  return (await getNote(context, String(params.id))).title;
}

export default async function NoteDetailPage({ context, params }: ModulePageProps) {
  const note = await getNote(context, String(params.id));
  const notebooks = await listNotebooks(context);
  return (
    <NoteDetail
      appId={note.appId}
      noteId={note.id}
      title={note.title}
      body={note.body}
      notebook={notebooks.find((notebook) => notebook.id === note.notebookId)?.name ?? ""}
      visibility={note.visibility}
      createdAt={note.createdAt.toISOString().slice(0, 10)}
    />
  );
}
