import { redirect } from "next/navigation";

import { requireApp } from "@avrik-ai/core-platform/server";

import { directory } from "../../../lib/directory";

export const dynamic = "force-dynamic";

/**
 * An App's landing page, where the App switcher goes (005 US3). An App that's removed, unknown or out of reach sends
 * the person home with a notice (FR-025); pages inside a reachable App still answer not found on deny.
 */
export default async function AppHome({ params }: { params: Promise<{ app: string }> }) {
  const { app } = await params;
  const { app: found } = await requireApp(directory, { app, returnTo: `/demo/${app}`, home: "/" });
  redirect(`/demo/${found.id}/projects`);
}
