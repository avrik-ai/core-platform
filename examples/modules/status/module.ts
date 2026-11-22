/** The status module's manifest: one page, no settings (feature 007). */
import { defineModule } from "@avrik-ai/core-platform/platform";
import { Activity } from "lucide-react";

import { statusAuthorization } from "./authorization";
import { STATUS_ACCENT } from "./brand";

export const statusModule = defineModule({
  authorization: statusAuthorization,
  icon: Activity,
  accent: STATUS_ACCENT,
  nav: [{ label: "Status", page: "status", action: "status:health:read" }],
  pages: { status: { action: "status:health:read", load: () => import("./pages/status") } },
});
