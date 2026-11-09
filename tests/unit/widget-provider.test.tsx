import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ChartCard } from "../../src/ui/widgets/chart-card/chart-card";
import { DataTable } from "../../src/ui/widgets/data-table/data-table";
import { DateRangeFilter } from "../../src/ui/widgets/date-range-filter/date-range-filter";
import { KpiCard } from "../../src/ui/widgets/kpi-card/kpi-card";
import { useWidgetFormat, WidgetProvider } from "../../src/ui/widgets/widget-provider";

function Probe() {
  const { locale, timeZone, formatNumber, formatDate, labels } = useWidgetFormat();
  return (
    <div>
      <span data-testid="settings">{`${locale} ${timeZone}`}</span>
      <span data-testid="number">{formatNumber(1234567.5)}</span>
      <span data-testid="date">{formatDate(new Date(Date.UTC(2026, 0, 1, 1, 0)))}</span>
      <span data-testid="label">{labels.retry}</span>
    </div>
  );
}

describe("WidgetProvider", () => {
  it("defaults to en-US and UTC", () => {
    render(<Probe />);
    expect(screen.getByTestId("settings")).toHaveTextContent("en-US UTC");
    expect(screen.getByTestId("number")).toHaveTextContent("1,234,567.5");
    expect(screen.getByTestId("date")).toHaveTextContent("Jan 1, 2026");
    expect(screen.getByTestId("label")).toHaveTextContent("Try again");
  });

  it("changes number and date output with the supplied locale and time zone", () => {
    render(
      <WidgetProvider locale="de-DE" timeZone="America/Los_Angeles">
        <Probe />
      </WidgetProvider>,
    );
    expect(screen.getByTestId("number")).toHaveTextContent("1.234.567,5");
    // 01:00 UTC on January 1 is still December 31 in Los Angeles.
    expect(screen.getByTestId("date")).toHaveTextContent("31.12.2025");
  });

  it("applies the locale to KpiCard", () => {
    render(
      <WidgetProvider locale="de-DE">
        <KpiCard label="Users" value={1234567} />
      </WidgetProvider>,
    );
    expect(screen.getByTestId("kpi-value")).toHaveTextContent("1.234.567");
  });

  it("applies the locale to DataTable numbers and totals", () => {
    const rows = Array.from({ length: 1500 }, (_, index) => ({ id: String(index), seats: 2000 }));
    render(
      <WidgetProvider locale="de-DE">
        <DataTable
          caption="Seats"
          rows={rows}
          getRowId={(row) => row.id}
          columns={[{ id: "seats", header: "Seats", accessor: (row) => row.seats, numeric: true }]}
        />
      </WidgetProvider>,
    );
    expect(screen.getAllByText("2.000").length).toBeGreaterThan(0);
    expect(screen.getByText("1.500 rows")).toBeInTheDocument();
  });

  it("applies the locale to ChartCard's table", async () => {
    render(
      <WidgetProvider locale="de-DE">
        <ChartCard
          title="Usage"
          type="bar"
          xKey="month"
          series={[{ key: "runs", label: "Runs" }]}
          data={[{ month: "Jan", runs: 1200 }]}
        />
      </WidgetProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByRole("cell", { name: "1.200" })).toBeInTheDocument();
  });

  it("applies the locale and time zone to DateRangeFilter", () => {
    render(
      <WidgetProvider locale="de-DE" timeZone="UTC">
        <DateRangeFilter value={{ from: new Date(Date.UTC(2026, 0, 5)), to: new Date(Date.UTC(2026, 0, 12)) }} />
      </WidgetProvider>,
    );
    expect(screen.getByRole("button", { name: "05.01.2026 - 12.01.2026" })).toBeInTheDocument();
  });

  it("lets a widget's labels override the provider's", () => {
    render(
      <WidgetProvider labels={{ retry: "Provider retry", noResults: "Provider empty" }}>
        <KpiCard label="Users" value={5} status="error" onRetry={() => undefined} labels={{ retry: "Widget retry" }} />
        <KpiCard label="Revenue" value={null} />
      </WidgetProvider>,
    );
    expect(screen.getByRole("button", { name: "Widget retry" })).toBeInTheDocument();
    expect(screen.getByText("Provider empty")).toBeInTheDocument();
  });
});
