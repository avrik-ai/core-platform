import type { ModuleAdminPageProps } from "@avrik-ai/core-platform/server";

import { ReportsView } from "../views/lazy";

export default async function OrgReportsPage({ context }: ModuleAdminPageProps) {
  return <ReportsView scope={context.org.name} />;
}
