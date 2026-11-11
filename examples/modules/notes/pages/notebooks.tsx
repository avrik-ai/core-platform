import type { ModulePageProps } from "@avrik/core-platform/server";

import { listNotebooks, listNotes } from "../data";
import { NotebooksList } from "../views/notebooks-list";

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
