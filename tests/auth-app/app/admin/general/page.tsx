import { OrgSettingsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function OrgSettingsPage() {
  return (
    <AdminPage
      action="platform:settings:manage"
      capabilities={["platform:org:delete", "platform:role:grant-any"]}
      returnTo="/admin/general"
    >
      <OrgSettingsScreen />
    </AdminPage>
  );
}
