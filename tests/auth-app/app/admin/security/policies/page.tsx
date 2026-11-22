import { PermissionSetsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function PoliciesPage() {
  return (
    <AdminPage
      action="platform:policy:read"
      capabilities={["platform:policy:read", "platform:policy:manage", "platform:guardrail:exempt"]}
      returnTo="/admin/security/policies"
    >
      <PermissionSetsScreen />
    </AdminPage>
  );
}
