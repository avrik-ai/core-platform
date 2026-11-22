/**
 * A product's directory setup (005 contracts/server-directory.md). test-consumer type-checks it without
 * @aws-sdk/client-sesv2 installed, and builds an app that mounts the API from it.
 */
import "server-only";

import {
  type AppModule,
  createCorePlatformDirectory,
  defineAppModule,
  homeFor,
  requireApp,
  sesMailer,
} from "@avrik-ai/core-platform/server";
import { z } from "zod";

import { authz } from "./authz";

export const consumerApp = defineAppModule({
  id: "consumer",
  label: "Consumer",
  description: "Saved reports.",
  settings: {
    label: "Reports",
    schema: z.object({ pageSize: z.number().int().min(10).max(100).describe("Rows per page") }),
    defaults: { pageSize: 25 },
  },
});

/** Feature 007's manifest takes an AppModule unchanged as its `app` field (FR-019). */
type FutureManifest = { id: string; app: AppModule };
export const manifest: FutureManifest = { id: "consumer", app: consumerApp };

export const directory = createCorePlatformDirectory(authz, { modules: [consumerApp] });
export const mailer = sesMailer({ from: "Consumer <no-reply@consumer.example>" });

export async function landing(): Promise<string> {
  const { access, app } = await requireApp(directory, { app: "reports" });
  const home = await homeFor(access);
  return home.kind === "app" ? home.slug : app.slug;
}
