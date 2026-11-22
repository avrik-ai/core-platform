import type { ModulePageProps } from "@avrik-ai/core-platform/server";

import { listNotebooks, listNotes } from "../data";
import { NotebooksList } from "../views/lazy";

export default async function NotebooksPage({ context }: ModulePageProps) {
  const [notebooks, notes] = await Promise.all([listNotebooks(context), listNotes(context)]);
  return (
    <NotebooksList
      notebooks={notebooks.map((notebook) => ({
        id: notebook.id,
        name: notebook.name,
        notes: notes.filter((note) => note.notebookId === notebook.id).length,
      }))}
    />
  );
}
