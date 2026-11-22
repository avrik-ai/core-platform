/**
 * The example modules' authorization and App declarations: plain data with no React, for tooling that runs outside
 * Next.js, such as the seed. The console itself composes the full manifests in console.ts.
 */
import type { AppModule, ModuleAuthorization } from "@avrik-ai/core-platform/server";

import { notesApp } from "../modules/notes/app";
import { notesAuthorization } from "../modules/notes/authorization";
import { reportsApp } from "../modules/reports/app";
import { reportsAuthorization } from "../modules/reports/authorization";
import { statusAuthorization } from "../modules/status/authorization";
import { testingAuthorization } from "./testing/authorization";

export const exampleDeclarations: { authorization: ModuleAuthorization; app?: AppModule }[] = [
  { authorization: notesAuthorization, app: notesApp },
  { authorization: reportsAuthorization, app: reportsApp },
  { authorization: statusAuthorization },
  ...(process.env.CONSOLE_E2E === "1" ? [{ authorization: testingAuthorization }] : []),
];
