import { AuditLogScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../lib/admin-page";

export const dynamic = "force-dynamic";

/**
 * Admin › Security › Audit log (008). The records are checked on the server: org-wide readers see the org's, App
 * Admins only their Apps', and anyone else gets not found.
 */
export default function AuditPage() {
  return (
    <AdminPage capabilities={[]} returnTo="/admin/audit">
      <AuditLogScreen />
    </AdminPage>
  );
}
