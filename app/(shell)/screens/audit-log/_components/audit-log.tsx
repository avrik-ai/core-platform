"use client";

import { useMemo, useState } from "react";

import {
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  DateRangeFilter,
  type DateRangeValue,
} from "@avrik-ai/core-platform/ui";

import { PreviewMarker } from "../../../../_components/preview-marker";
import { usePreviewState } from "../../../../_components/use-preview-state";
import {
  AUDIT_DECISIONS,
  AUDIT_REFERENCE_TIME,
  type AuditDecision,
  type MockAuditEvent,
  mockAuditEvents,
} from "../../../../_data/audit-events";

const DAY = 24 * 60 * 60 * 1000;

const PRESETS = [7, 30].map((days) => ({
  label: `Last ${days} days`,
  range: { from: new Date(AUDIT_REFERENCE_TIME - days * DAY), to: new Date(AUDIT_REFERENCE_TIME) },
}));

function DecisionBadge({ decision }: { decision: AuditDecision }) {
  return decision === "Allow" ? (
    <Badge className="bg-success text-success-foreground">Allow</Badge>
  ) : (
    <Badge variant="destructive">Deny</Badge>
  );
}

const columns: DataTableColumn<MockAuditEvent>[] = [
  { id: "at", header: "Time", accessor: (event) => event.at, sortable: true },
  { id: "actor", header: "Actor", accessor: (event) => event.actor, sortable: true },
  { id: "action", header: "Action", accessor: (event) => event.action },
  { id: "resource", header: "Resource", accessor: (event) => event.resource },
  {
    id: "decision",
    header: "Decision",
    accessor: (event) => event.decision,
    cell: (event) => <DecisionBadge decision={event.decision} />,
    filter: { options: AUDIT_DECISIONS.map((decision) => ({ label: decision, value: decision })) },
  },
  { id: "determiningPolicy", header: "Determining policy", accessor: (event) => event.determiningPolicy },
];

/** Follows the Users screen's card and toolbar layout, because the upstream template has no audit log screen. */
export function AuditLog() {
  const state = usePreviewState();
  const [range, setRange] = useState<DateRangeValue | undefined>();

  const rows = useMemo(() => {
    if (state !== "normal") return [];
    if (!range) return mockAuditEvents;
    const from = range.from.getTime();
    const to = (range.to ?? range.from).getTime() + DAY;
    return mockAuditEvents.filter((event) => event.at.getTime() >= from && event.at.getTime() < to);
  }, [state, range]);

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Audit log</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Authorization decisions and admin changes, with the policies that determined them.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          <PreviewMarker showStates />
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          caption="Audit events"
          columns={columns}
          getRowId={(event) => event.id}
          rows={rows}
          toolbar={<DateRangeFilter onChange={setRange} presets={PRESETS} {...(range ? { value: range } : {})} />}
          emptyMessage="No events match this view."
          {...(state === "loading" ? { status: "loading" as const } : {})}
          {...(state === "error"
            ? { status: "error" as const, errorMessage: "Events could not be loaded.", onRetry: () => undefined }
            : {})}
        />
      </CardContent>
    </Card>
  );
}
