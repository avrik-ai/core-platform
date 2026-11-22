/** The notes dashboard tab on the App's home (FR-027). */
import type { ModulePageProps } from "@avrik-ai/core-platform/server";

import { noteStats } from "../data";
import { NotesDashboard } from "../views/lazy";

export default async function NotesDashboardPage({ context }: ModulePageProps) {
  return <NotesDashboard {...(await noteStats(context))} />;
}
