/** The reports module's manifest: a paid module with one page and one Admin item (feature 007). */
import { defineModule } from "@avrik/core-platform/platform";
import { ChartColumn } from "lucide-react";

import { reportsApp } from "./app";
import { reportsAuthorization } from "./authorization";

export const reportsModule = defineModule({
  authorization: reportsAuthorization,
  app: reportsApp,
  icon: ChartColumn,
  nav: [{ label: "Reports", page: "reports", action: "reports:report:read" }],
  pages: { reports: { action: "reports:report:read", load: () => import("./pages/reports") } },
  admin: [
    { label: "Org reports", path: "org", action: "reports:report:read", load: () => import("./pages/org-reports") },
  ],
});
