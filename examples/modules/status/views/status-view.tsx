"use client";

/** The status page. Its marker lets the bundle test prove other modules' pages don't load it (SC-009). */
import { Badge, Card, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

export const STATUS_MARKER = "__STATUS_MODULE_MARKER__";

export function StatusView(props: { app: string }) {
  return (
    <Card data-marker={STATUS_MARKER}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Status <Badge variant="outline">Operational</Badge>
        </CardTitle>
        <CardDescription>Everything in {props.app} is working.</CardDescription>
      </CardHeader>
    </Card>
  );
}
