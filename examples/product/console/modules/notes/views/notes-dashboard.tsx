"use client";

/** The notes dashboard tab: platform widgets only (feature 001's KPI and chart cards, FR-027). */
import { ChartCard, KpiCard } from "@avrik-ai/core-platform/ui";

export function NotesDashboard(props: { total: number; series: { day: string; notes: number }[] }) {
  const recent = props.series.reduce((sum, point) => sum + point.notes, 0);
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <KpiCard label="Notes you can read" value={props.total} />
      <KpiCard label="New in the last 14 days" value={recent} />
      <div className="md:col-span-3">
        <ChartCard
          title="New notes per day"
          type="bar"
          data={props.series}
          xKey="day"
          series={[{ key: "notes", label: "Notes" }]}
        />
      </div>
    </div>
  );
}
