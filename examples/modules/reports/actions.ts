"use server";

import { redirect } from "next/navigation";

import { consoleAccess } from "@avrik-ai/core-platform/server";
import { z } from "zod";

/**
 * The reports module's server action (feature 009, research R15): creating a report, a write action, so the read-only
 * stage refuses it on the server as well as in the screen. Like notes', it gets the request's access from the console
 * with consoleAccess, scoped to the App, and authorizes before anything happens.
 */
import { randomUUID } from "node:crypto";

const input = z.object({
  appId: z.string().uuid(),
  // The reports page's address, context.href("reports"): /{org}/{app}/reports/reports.
  base: z.string().regex(/^\/[a-z0-9-]+\/[a-z0-9-]+\/reports\/reports$/),
});

export async function createReportAction(formData: FormData): Promise<void> {
  const data = input.parse(Object.fromEntries(formData));
  const access = await consoleAccess({ appId: data.appId });
  await access.authorize("reports:report:create", { type: "reports::Report", id: randomUUID(), appId: data.appId });
  redirect(`${data.base}?created=1`);
}
