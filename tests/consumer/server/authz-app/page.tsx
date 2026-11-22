import { AccessProvider, Can } from "@avrik-ai/core-platform/platform";

import { reportPage } from "../../lib/authz";

export const dynamic = "force-dynamic";

export default async function ReportPage() {
  const canDelete = await reportPage("r1", "00000000-0000-7000-8000-000000000001");
  return (
    <AccessProvider capabilities={{ at: new Date().toISOString(), allowed: { "consumer:report:delete": canDelete } }}>
      <Can action="consumer:report:delete">
        <button type="button">Delete</button>
      </Can>
    </AccessProvider>
  );
}
