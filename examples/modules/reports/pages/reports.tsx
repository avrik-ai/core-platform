import { AccessProvider } from "@avrik-ai/core-platform/platform";
import type { ModulePageProps } from "@avrik-ai/core-platform/server";

import { createReportAction } from "../actions";
import { ReportsView } from "../views/lazy";

export default async function ReportsPage({ context, searchParams }: ModulePageProps) {
  // "New report" follows the capability map: disabled with the reason while the module is read-only (feature 009).
  const capabilities = await context.access.capabilities(["reports:report:create"], {
    type: "reports::Report",
    id: "new",
    appId: context.app.id,
  });
  return (
    <AccessProvider capabilities={capabilities}>
      <ReportsView
        scope={context.app.name}
        create={{ action: createReportAction, appId: context.app.id, base: context.href("reports") }}
        created={searchParams.created === "1"}
      />
    </AccessProvider>
  );
}
