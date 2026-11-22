import { MembersScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function MembersPage() {
  return (
    <AdminPage
      action="platform:user:read"
      capabilities={["platform:user:manage", "platform:role:assign", "platform:team:read"]}
      returnTo="/admin/org/users"
    >
      <MembersScreen paths={{ roles: "/admin/security/roles" }} />
    </AdminPage>
  );
}
