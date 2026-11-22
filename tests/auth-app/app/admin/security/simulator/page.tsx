import { PolicySimulatorScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

export default function SimulatorPage() {
  return (
    <AdminPage
      action="platform:policy:read"
      capabilities={["platform:policy:read"]}
      returnTo="/admin/security/simulator"
    >
      <PolicySimulatorScreen />
    </AdminPage>
  );
}
