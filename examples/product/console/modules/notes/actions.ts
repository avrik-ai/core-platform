"use server";

import { redirect } from "next/navigation";

/**
 * The notes module's server actions. They can't receive the page's context, so they get the request's access from the
 * console with consoleAccess, scoped to the App, and authorize in data.ts like every other path.
 */
import { consoleAccess } from "@avrik/core-platform/server";
import { z } from "zod";

import { createNote } from "./data";

const input = z.object({
  appId: z.string().uuid(),
  // The notes page's address, context.href("notes"): /{org}/{app}/notes/notes.
  base: z.string().regex(/^\/[a-z0-9-]+\/[a-z0-9-]+\/notes\/notes$/),
  notebookId: z.string().uuid(),
  title: z.string().trim().min(1, "Give the note a title.").max(200),
  body: z.string().max(10_000).default(""),
  visibility: z.enum(["private", "shared"]).default("shared"),
});

export async function createNoteAction(formData: FormData): Promise<void> {
  const data = input.parse(Object.fromEntries(formData));
  const access = await consoleAccess({ appId: data.appId });
  const note = await createNote(access, data.appId, data);
  redirect(`${data.base}/${note.id}`);
}
