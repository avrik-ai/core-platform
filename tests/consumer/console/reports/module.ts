/**
 * A product's module (feature 007, contracts/console.md): navigation, pages, a dashboard, an Admin page and settings.
 * Feature 009: it's a paid module, with its upgrade screen's text and link.
 */
import { defineModule } from "@avrik-ai/core-platform/platform";
import { defineAppModule } from "@avrik-ai/core-platform/server";
import { FileChartColumn } from "lucide-react";
import { z } from "zod";

import { reportsAuthorization } from "./authorization";

export const reportsModule = defineModule({
  authorization: reportsAuthorization,
  app: defineAppModule({
    id: "reports",
    label: "Reports",
    description: "Saved reports.",
    license: { required: true },
    settings: {
      label: "Reports",
      schema: z.object({ pageSize: z.number().int().min(10).max(100).describe("Rows per page") }),
      defaults: { pageSize: 25 },
    },
  }),
  icon: FileChartColumn,
  accent: "#1d4ed8",
  upgrade: { text: "Reports saves and shares reports.", href: "https://consumer.example/pricing", label: "See plans" },
  nav: [{ label: "Reports", page: "reports", action: "reports:report:read" }],
  pages: {
    reports: { action: "reports:report:read", load: () => import("./pages/list") },
    "reports/[id]": { action: "reports:report:read", title: "Report", load: () => import("./pages/list") },
  },
  dashboard: { label: "Reports", action: "reports:report:read", load: () => import("./pages/list") },
  admin: [
    { label: "Report exports", path: "exports", action: "reports:exports:manage", load: () => import("./pages/admin") },
  ],
});
