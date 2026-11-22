/** A paid module: entitled only with an unexpired entitlement (feature 005's declaration). */
import { defineAppModule } from "@avrik-ai/core-platform/server";

export const reportsApp = defineAppModule({
  id: "reports",
  label: "Reports",
  description: "Usage reports, the example paid module.",
  license: { required: true },
});
