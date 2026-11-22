"use client";

import { useMemo, useState } from "react";

import {
  Button,
  ChartCard,
  DataTable,
  type DataTableColumn,
  type DataTableState,
  DateRangeFilter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  KpiCard,
  useWidgetFormat,
  WidgetProvider,
} from "@avrik-ai/core-platform/ui";
import { MoreHorizontalIcon, UsersIcon } from "lucide-react";

import { createMockUsers, type MockUser, mockUsers, ROLES, STATUSES, TEAMS } from "../../_data/users";
import type { ExampleMap } from "../types";

const toOptions = (values: readonly string[]) => values.map((value) => ({ label: value, value }));

const userColumns: DataTableColumn<MockUser>[] = [
  { id: "name", header: "Name", accessor: (user) => user.name, sortable: true },
  { id: "email", header: "Email", accessor: (user) => user.email, sortable: true },
  { id: "role", header: "Role", accessor: (user) => user.role, filter: { options: toOptions(ROLES) } },
  { id: "team", header: "Team", accessor: (user) => user.team, filter: { options: toOptions(TEAMS) } },
  { id: "status", header: "Status", accessor: (user) => user.status, filter: { options: toOptions(STATUSES) } },
  { id: "lastActiveAt", header: "Last active", accessor: (user) => user.lastActiveAt, sortable: true },
];

const getUserId = (user: MockUser) => user.id;

function UserActions({ user }: { user: MockUser }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${user.email}`}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem>View</DropdownMenuItem>
          <DropdownMenuItem>Edit</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const SERVER_TOTAL = 12_450;

/** Stands in for a product that fetches one page at a time. */
function ServerModeTable() {
  const [state, setState] = useState<DataTableState>({
    pageIndex: 0,
    pageSize: 25,
    sort: null,
    search: "",
    filters: {},
  });
  const rows = useMemo(
    () => createMockUsers(state.pageSize * (state.pageIndex + 1)).slice(state.pageSize * state.pageIndex),
    [state.pageIndex, state.pageSize],
  );
  return (
    <DataTable
      mode="server"
      caption="Users from the server"
      columns={userColumns}
      getRowId={getUserId}
      rows={rows}
      rowCount={SERVER_TOTAL}
      state={state}
      onStateChange={setState}
    />
  );
}

type LongRow = { id: string; description: string; count: number };

const longRows: LongRow[] = [
  {
    id: "a",
    description:
      "A very long description that doesn't fit in a dense table cell, so the table truncates it while keeping the full value available.",
    count: 1234567,
  },
  { id: "b", description: "A short description", count: 12 },
];

const longColumns: DataTableColumn<LongRow>[] = [
  { id: "description", header: "Description", accessor: (row) => row.description },
  { id: "count", header: "Count", accessor: (row) => row.count, numeric: true },
];

const chartData = [
  { month: "Jan", runs: 1200, errors: 40 },
  { month: "Feb", runs: 1850, errors: 22 },
  { month: "Mar", runs: 1600, errors: 31 },
  { month: "Apr", runs: 2100, errors: 18 },
];
const chartSeries = [
  { key: "runs", label: "Runs" },
  { key: "errors", label: "Errors" },
];
const chartBase = { title: "Usage", description: "Runs and errors by month", xKey: "month", series: chartSeries };
const noRetry = () => undefined;

function LocalizedKpi() {
  const { formatDate } = useWidgetFormat();
  return <KpiCard label="Aktive Nutzer" value={1234567} footnote={formatDate(new Date(Date.UTC(2026, 0, 1, 1, 0)))} />;
}

const rangeStart = new Date(Date.UTC(2026, 0, 5));
const rangeEnd = new Date(Date.UTC(2026, 0, 12));

export const widgetsExamples: ExampleMap = {
  "data-table/Default": () => (
    <DataTable
      caption="Users"
      columns={userColumns}
      getRowId={getUserId}
      rows={mockUsers}
      selectable
      rowActions={(user) => <UserActions user={user} />}
    />
  ),
  "data-table/Server mode": () => <ServerModeTable />,
  "data-table/Long text": () => (
    <DataTable caption="Long values" columns={longColumns} getRowId={(row) => row.id} rows={longRows} />
  ),
  "data-table/Loading": () => (
    <DataTable caption="Users" columns={userColumns} getRowId={getUserId} rows={[]} status="loading" />
  ),
  "data-table/Empty": () => (
    <DataTable
      caption="Users"
      columns={userColumns}
      getRowId={getUserId}
      rows={[]}
      emptyMessage="No users match this view."
    />
  ),
  "data-table/Error": () => (
    <DataTable
      caption="Users"
      columns={userColumns}
      getRowId={getUserId}
      rows={[]}
      status="error"
      errorMessage="The request timed out."
      onRetry={noRetry}
    />
  ),
  "chart-card/Line": () => <ChartCard {...chartBase} type="line" data={chartData} />,
  "chart-card/Area": () => <ChartCard {...chartBase} type="area" data={chartData} />,
  "chart-card/Bar": () => <ChartCard {...chartBase} type="bar" data={chartData} />,
  "chart-card/Donut": () => (
    <ChartCard
      {...chartBase}
      title="Runs by month"
      type="donut"
      data={chartData}
      series={[chartSeries[0] as (typeof chartSeries)[number]]}
    />
  ),
  "chart-card/Single point": () => <ChartCard {...chartBase} type="line" data={chartData.slice(0, 1)} />,
  "chart-card/Loading": () => <ChartCard {...chartBase} type="line" data={[]} status="loading" />,
  "chart-card/Empty": () => <ChartCard {...chartBase} type="line" data={[]} emptyMessage="No runs in this period." />,
  "chart-card/Error": () => (
    <ChartCard
      {...chartBase}
      type="line"
      data={[]}
      status="error"
      errorMessage="The request timed out."
      onRetry={noRetry}
    />
  ),
  "kpi-card/Default": () => (
    <KpiCard label="Active users" value={1250} footnote="Last 30 days" icon={<UsersIcon className="size-4" />} />
  ),
  "kpi-card/Increase": () => (
    <KpiCard label="Revenue" value="$1,250.00" change={{ value: "+12.5%", direction: "up" }} />
  ),
  "kpi-card/Decrease": () => (
    <KpiCard label="New customers" value={1234} change={{ value: "-20%", direction: "down" }} />
  ),
  "kpi-card/No change": () => <KpiCard label="Error rate" value="0.2%" change={{ value: "0%", direction: "flat" }} />,
  "kpi-card/Large number": () => <KpiCard label="Requests" value={9876543210} />,
  "kpi-card/Loading": () => <KpiCard label="Active users" value={null} status="loading" />,
  "kpi-card/Empty": () => <KpiCard label="Active users" value={null} emptyMessage="No data yet." />,
  "kpi-card/Error": () => (
    <KpiCard label="Active users" value={null} status="error" errorMessage="The request timed out." onRetry={noRetry} />
  ),
  "kpi-card/Locale and time zone": () => (
    <WidgetProvider locale="de-DE" timeZone="America/Los_Angeles">
      <LocalizedKpi />
    </WidgetProvider>
  ),
  "date-range-filter/Default": () => <DateRangeFilter />,
  "date-range-filter/With presets": () => (
    <DateRangeFilter
      value={{ from: rangeStart, to: rangeEnd }}
      presets={[{ label: "Second week of January", range: { from: rangeStart, to: rangeEnd } }]}
    />
  ),
};
