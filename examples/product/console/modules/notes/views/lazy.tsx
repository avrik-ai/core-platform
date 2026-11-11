"use client";

/**
 * The notes module's views, each loaded as its own chunk (feature 007, research R3). Turbopack merges a route's client
 * components into shared chunks, and every module page is behind the console's one catch-all route, so a module loads
 * its views through next/dynamic: opening another module's page then never downloads them (SC-009).
 */
import dynamic from "next/dynamic";

export const NotesTable = dynamic(() => import("./notes-table").then((module) => module.NotesTable));
export const NoteDetail = dynamic(() => import("./note-detail").then((module) => module.NoteDetail));
export const NoteForm = dynamic(() => import("./note-form").then((module) => module.NoteForm));
export const NotebooksList = dynamic(() => import("./notebooks-list").then((module) => module.NotebooksList));
export const NotesDashboard = dynamic(() => import("./notes-dashboard").then((module) => module.NotesDashboard));
