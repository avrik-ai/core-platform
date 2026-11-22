"use server";

import { redirect } from "next/navigation";

/**
 * The notes module's server actions. They can't receive the page's context, so they get the request's access from the
 * console with consoleAccess, scoped to the App, and authorize in data.ts like every other path.
 */
import { consoleAccess } from "@avrik-ai/core-platform/server";
import { z } from "zod";

import { createNote, getNote } from "./data";

const input = z.object({
  appId: z.string().uuid(),
  // The notes page's address, context.href("notes"): /{org}/{app}/notes/notes, or /{app}/notes/notes in a single-org
  // installation (feature 013).
  base: z.string().regex(/^(?:\/[a-z0-9-]+)?\/[a-z0-9-]+\/notes\/notes$/),
  notebookId: z.string().uuid(),
  title: z.string().trim().min(1, "Give the note a title.").max(200),
  body: z.string().max(10_000).default(""),
  visibility: z.enum(["private", "shared"]).default("shared"),
});

const exportInput = z.object({ appId: z.string().uuid(), noteId: z.string().uuid() });

/**
 * Downloads a note's text. Reading it is authorized like the page (not found on deny), and the export is recorded in the
 * audit log before the text is returned (feature 011): if it can't be recorded, the person gets an error, not the text.
 */
export async function exportNoteAction(appId: string, noteId: string): Promise<{ title: string; body: string }> {
  const data = exportInput.parse({ appId, noteId });
  const access = await consoleAccess({ appId: data.appId, module: "notes" });
  const note = await getNote({ access, app: { id: data.appId } }, data.noteId);
  await access.audit.record({
    action: "notes:note:export",
    resource: { type: "notes::Note", id: note.id, appId: note.appId },
    details: { length: note.body.length },
  });
  return { title: note.title, body: note.body };
}

export async function createNoteAction(formData: FormData): Promise<void> {
  const data = input.parse(Object.fromEntries(formData));
  const access = await consoleAccess({ appId: data.appId });
  const note = await createNote(access, data.appId, data);
  redirect(`${data.base}/${note.id}`);
}
