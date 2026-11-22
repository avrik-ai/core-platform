import { CloudSetupScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

/** Admin › Cloud Settings › Connection setup (006 US5): managers only. */
export default function CloudSetupPage() {
  return (
    <AdminPage
      action="platform:cloudaccount:manage"
      capabilities={["platform:cloudaccount:manage"]}
      returnTo="/admin/cloud/setup"
    >
      <CloudSetupScreen accountsHref="/admin/cloud/accounts" />
    </AdminPage>
  );
}
