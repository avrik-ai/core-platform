import { Suspense } from "react";

import { AuditLog } from "./_components/audit-log";

export default function AuditLogPage() {
  return (
    <Suspense>
      <AuditLog />
    </Suspense>
  );
}
