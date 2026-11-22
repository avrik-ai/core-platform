"use client";

/** A client component importing ./platform: the build must not pull server-only into the browser (T087). */
import { Can, Gate, useConsoleContext } from "@avrik-ai/core-platform/platform";
import { Button } from "@avrik-ai/core-platform/ui";

export function ReportActions() {
  const { orgName } = useConsoleContext();
  return (
    <div>
      <p>{orgName}</p>
      <Can action="reports:report:delete">
        <Gate action="reports:report:delete" reason="Ask an admin to delete reports.">
          <Button type="button">Delete</Button>
        </Gate>
      </Can>
    </div>
  );
}
