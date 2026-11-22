"use client";

/** The reports page. Its marker lets the bundle test prove other modules' pages don't load it (SC-009). */
import { Gate } from "@avrik-ai/core-platform/platform";
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@avrik-ai/core-platform/ui";

export const REPORTS_MARKER = "__REPORTS_MODULE_MARKER__";

export function ReportsView(props: {
  scope: string;
  /** Feature 009: the "New report" form, on the App's page. */
  create?: { action: (formData: FormData) => Promise<void>; appId: string; base: string };
  created?: boolean;
}) {
  return (
    <Card data-marker={REPORTS_MARKER}>
      <CardHeader>
        <CardTitle>Reports</CardTitle>
        <CardDescription>Usage reports for {props.scope}.</CardDescription>
        {props.create ? (
          <CardAction>
            <form action={props.create.action}>
              <input type="hidden" name="appId" value={props.create.appId} />
              <input type="hidden" name="base" value={props.create.base} />
              <Gate action="reports:report:create">
                <Button type="submit" size="sm">
                  New report
                </Button>
              </Gate>
            </form>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">
        {props.created ? <p role="status">The report was created.</p> : "No reports yet."}
      </CardContent>
    </Card>
  );
}
