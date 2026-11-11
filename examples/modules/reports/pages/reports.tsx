import type { ModulePageProps } from "@avrik/core-platform/server";

import { ReportsView } from "../views/lazy";

export default async function ReportsPage({ context }: ModulePageProps) {
  return <ReportsView scope={context.app.name} />;
}
