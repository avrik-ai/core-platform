import { defineModule } from "@avrik-ai/core-platform/platform";
import { FlaskConical } from "lucide-react";

import { testingAuthorization } from "./authorization";

export const testingModule = defineModule({
  authorization: testingAuthorization,
  icon: FlaskConical,
  nav: [{ label: "Slow page", page: "slow", action: "testing:page:read" }],
  pages: {
    boom: { action: "testing:page:read", load: () => import("./boom") },
    slow: { action: "testing:page:read", load: () => import("./slow") },
  },
});
