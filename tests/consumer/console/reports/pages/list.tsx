import type { ModulePageProps } from "@avrik/core-platform/server";

import { ReportActions } from "../views/report-actions";

export default async function ReportsPage({ context }: ModulePageProps) {
  return (
    <section>
      <h1>Reports in {context.app.name}</h1>
      <ReportActions />
    </section>
  );
}
