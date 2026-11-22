import { TeamsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function TeamsPage() {
  return (
    <AdminPage
      action="platform:team:read"
      capabilities={["platform:team:manage", "platform:role:assign", "platform:user:read"]}
      returnTo="/admin/org/teams"
    >
      <TeamsScreen />
    </AdminPage>
  );
}
