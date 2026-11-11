"use client";

/** The reports page. Its marker lets the bundle test prove other modules' pages don't load it (SC-009). */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik/core-platform/ui";

export const REPORTS_MARKER = "__REPORTS_MODULE_MARKER__";

export function ReportsView(props: { scope: string }) {
  return (
    <Card data-marker={REPORTS_MARKER}>
      <CardHeader>
        <CardTitle>Reports</CardTitle>
        <CardDescription>Usage reports for {props.scope}.</CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">No reports yet.</CardContent>
    </Card>
  );
}
