import { ServiceAccountsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../lib/admin-page";

export const dynamic = "force-dynamic";

/**
 * Admin › Organization › Service accounts and API keys (008). The list is checked on the server: org-wide managers see
 * every service account, App Admins only their Apps'.
 */
export default function ServiceAccountsPage() {
  return (
    <AdminPage capabilities={[]} returnTo="/admin/service-accounts">
      <ServiceAccountsScreen />
    </AdminPage>
  );
}
