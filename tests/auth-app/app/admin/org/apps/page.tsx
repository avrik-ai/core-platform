import { AppsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function AppsPage() {
  return (
    <AdminPage capabilities={["platform:app:create"]} returnTo="/admin/org/apps">
      <AppsScreen paths={{ appSettings: "/demo/{id}/settings" }} />
    </AdminPage>
  );
}
