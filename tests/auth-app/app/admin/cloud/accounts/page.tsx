import { CloudAccountsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

/** Admin › Cloud Settings › Cloud accounts (006). The list is checked on the server, item by item. */
export default function CloudAccountsPage() {
  return (
    <AdminPage capabilities={["platform:cloudaccount:manage"]} returnTo="/admin/cloud/accounts">
      <CloudAccountsScreen setupHref="/admin/cloud/setup" />
    </AdminPage>
  );
}
