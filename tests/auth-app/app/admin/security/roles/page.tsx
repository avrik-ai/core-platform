import { RolesScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function RolesPage() {
  return (
    <AdminPage
      action="platform:role:read"
      capabilities={["platform:role:read", "platform:role:manage", "platform:role:assign", "platform:policy:read"]}
      returnTo="/admin/security/roles"
    >
      <RolesScreen />
    </AdminPage>
  );
}
