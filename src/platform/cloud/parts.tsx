"use client";

/** Pieces shared by the cloud account screens: status badges and check outcomes. */
import { Badge } from "../../ui/index";
import { type CloudCheck, formatTime, OUTCOME_LABELS, TRIGGER_LABELS } from "./types";

const STATUS: Record<string, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  connected: { label: "Connected", variant: "secondary" },
  error: { label: "Error", variant: "destructive" },
  disconnected: { label: "Disconnected", variant: "outline" },
  pending: { label: "Pending", variant: "default" },
  expired: { label: "Expired", variant: "outline" },
};

export function StatusBadge({ status }: { status: string }) {
  const shown = STATUS[status] ?? { label: status, variant: "outline" as const };
  return <Badge variant={shown.variant}>{shown.label}</Badge>;
}

export function CheckOutcome({ check }: { check: CloudCheck }) {
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <span>
        {OUTCOME_LABELS[check.outcome]}
        {check.reachedAccountId ? ` (${check.reachedAccountId})` : ""}
      </span>
      <span className="text-muted-foreground text-xs">
        {TRIGGER_LABELS[check.trigger]}, {formatTime(check.at)}
        {check.reason ? `. ${check.reason}` : ""}
      </span>
    </div>
  );
}
