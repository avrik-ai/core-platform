/**
 * The reports module's manifest: a paid module with one page and one Admin item (feature 007), and what its upgrade
 * screen says (feature 009, FR-021).
 */
import { defineModule } from "@avrik-ai/core-platform/platform";
import { ChartColumn } from "lucide-react";

import { reportsApp } from "./app";
import { reportsAuthorization } from "./authorization";

export const reportsModule = defineModule({
  authorization: reportsAuthorization,
  app: reportsApp,
  icon: ChartColumn,
  nav: [{ label: "Reports", page: "reports", action: "reports:report:read" }],
  pages: { reports: { action: "reports:report:read", load: () => import("./pages/reports") } },
  upgrade: {
    text: "Reports shows how each App is used, with exports for your own analysis.",
    href: "https://example.com/reports",
    label: "See plans",
  },
  admin: [
    { label: "Org reports", path: "org", action: "reports:report:read", load: () => import("./pages/org-reports") },
  ],
});
