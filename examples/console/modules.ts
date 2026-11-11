/** The reference console's modules, in sidebar, palette and home-tab order. */
import { notesModule } from "../modules/notes";
import { reportsModule } from "../modules/reports";
import { statusModule } from "../modules/status";
import { testingModule } from "./testing/module";

/** The test-only `testing` module joins only for the console end-to-end tests (CONSOLE_E2E=1). */
export const exampleModules = [
  notesModule,
  reportsModule,
  statusModule,
  ...(process.env.CONSOLE_E2E === "1" ? [testingModule] : []),
];
