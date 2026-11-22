/**
 * The notes module's data access. Every read and write is authorized with feature 004's check: lists are scoped in SQL
 * by App, then batch-checked with Cedar, and single records answer not found on deny (constitution Principle II). The
 * console's page gate is only the coarse check before this.
 */
import "server-only";

import { notFound } from "next/navigation";

import { newId } from "@avrik-ai/core-platform/db";
import type { Access, ConsoleContext, ResourceRef } from "@avrik-ai/core-platform/server";
import { and, desc, eq, gte } from "drizzle-orm";

import { notesDb } from "./db/client";
import { notebooks, noteRows } from "./db/schema";

export type Note = typeof noteRows.$inferSelect;
export type Notebook = typeof notebooks.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const noteRef = (note: Pick<Note, "id" | "appId" | "visibility" | "createdBy">): ResourceRef => ({
  type: "notes::Note",
  id: note.id,
  appId: note.appId,
  attributes: { visibility: note.visibility },
  createdBy: note.createdBy,
});

const notebookRef = (notebook: Pick<Notebook, "id" | "appId">): ResourceRef => ({
  type: "notes::Notebook",
  id: notebook.id,
  appId: notebook.appId,
});

type InApp = Pick<ConsoleContext, "access"> & { app: Pick<ConsoleContext["app"], "id"> };

export async function listNotes(context: InApp): Promise<Note[]> {
  const rows = await notesDb()
    .select()
    .from(noteRows)
    .where(eq(noteRows.appId, context.app.id))
    .orderBy(desc(noteRows.createdAt))
    .limit(200);
  return context.access.filter("notes:note:read", rows, noteRef);
}

export async function getNote(context: InApp, id: string): Promise<Note> {
  if (!UUID.test(id)) notFound();
  const [row] = await notesDb()
    .select()
    .from(noteRows)
    .where(and(eq(noteRows.id, id), eq(noteRows.appId, context.app.id)))
    .limit(1);
  if (!row) notFound();
  await context.access.authorize("notes:note:read", noteRef(row));
  return row;
}

export async function listNotebooks(context: InApp): Promise<Notebook[]> {
  const rows = await notesDb()
    .select()
    .from(notebooks)
    .where(eq(notebooks.appId, context.app.id))
    .orderBy(notebooks.name);
  return context.access.filter("notes:notebook:read", rows, notebookRef);
}

export type NoteInput = { notebookId: string; title: string; body: string; visibility: "private" | "shared" };

/** Creates a note in an App. Authorized as a create of that note before anything is written. */
export async function createNote(access: Access, appId: string, input: NoteInput): Promise<Note> {
  const orgId = access.identity.orgId;
  if (!orgId || !UUID.test(input.notebookId)) notFound();
  const createdBy = access.identity.principal.type === "user" ? access.identity.principal.userId : null;
  const id = newId();
  await access.authorize("notes:note:create", noteRef({ id, appId, visibility: input.visibility, createdBy }));
  const [notebook] = await notesDb()
    .select()
    .from(notebooks)
    .where(and(eq(notebooks.id, input.notebookId), eq(notebooks.appId, appId)))
    .limit(1);
  if (!notebook) notFound();
  const [note] = await notesDb()
    .insert(noteRows)
    .values({
      id,
      orgId,
      appId,
      notebookId: notebook.id,
      title: input.title,
      body: input.body,
      visibility: input.visibility,
      createdBy,
    })
    .returning();
  if (!note) throw new Error("The note wasn't stored");
  return note;
}

/**
 * The dashboard's numbers: notes in the App the person may read, and of those, new notes per day for two weeks. Both
 * count only what the person may read, so the chart doesn't reveal private notes.
 */
export async function noteStats(context: InApp) {
  const since = new Date(Date.now() - 13 * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);
  const visible = await listNotes(context);
  const recent = await notesDb()
    .select()
    .from(noteRows)
    .where(and(eq(noteRows.appId, context.app.id), gte(noteRows.createdAt, since)));
  const byDay = new Map<string, number>();
  for (const note of await context.access.filter("notes:note:read", recent, noteRef)) {
    const day = note.createdAt.toISOString().slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const series = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(since.getTime() + index * 86_400_000).toISOString().slice(0, 10);
    return { day: day.slice(5), notes: byDay.get(day) ?? 0 };
  });
  return { total: visible.length, series };
}
