import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ChartCard, seriesColor } from "../../src/ui/widgets/chart-card/chart-card";

const data = [
  { month: "Jan", runs: 1200, errors: null },
  { month: "Feb", runs: 800, errors: 4 },
];
const series = [
  { key: "runs", label: "Runs" },
  { key: "errors", label: "Errors" },
];
const base = { title: "Usage", xKey: "month", series };

describe("ChartCard", () => {
  it("shows its title and description", () => {
    render(<ChartCard {...base} type="line" data={data} description="Last two months" />);
    expect(screen.getByText("Usage")).toBeInTheDocument();
    expect(screen.getByText("Last two months")).toBeInTheDocument();
  });

  it.each(["line", "area", "bar", "donut"] as const)("renders a %s chart without error", (type) => {
    const { container } = render(<ChartCard {...base} type={type} data={data} />);
    expect(container.querySelector("[data-slot=chart]")).toBeInTheDocument();
  });

  it("shows the same values in a table through View as table", async () => {
    render(<ChartCard {...base} type="bar" data={data} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "View as table" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);

    const table = screen.getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Runs" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "1,200" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "Feb" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View as table" })).toHaveAttribute("aria-pressed", "true");
  });

  it("uses formatValue in the table", async () => {
    render(<ChartCard {...base} type="bar" data={data} formatValue={(value) => `${value} ms`} />);
    await userEvent.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByRole("cell", { name: "1200 ms" })).toBeInTheDocument();
  });

  it("assigns chart tokens in order, then repeats", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(seriesColor)).toEqual([
      "var(--chart-1)",
      "var(--chart-2)",
      "var(--chart-3)",
      "var(--chart-4)",
      "var(--chart-5)",
      "var(--chart-1)",
      "var(--chart-2)",
    ]);
  });

  it("renders a chart for a single point", () => {
    const { container } = render(<ChartCard {...base} type="line" data={[{ month: "Jan", runs: 5, errors: 1 }]} />);
    expect(container.querySelector("[data-slot=chart]")).toBeInTheDocument();
    expect(container.querySelector("[data-widget-state=empty]")).not.toBeInTheDocument();
  });

  it.each([
    ["no rows", []],
    ["only null values", [{ month: "Jan", runs: null, errors: null }]],
  ])("shows the empty state for %s", (_name, rows) => {
    const { container } = render(<ChartCard {...base} type="line" data={rows} />);
    expect(container.querySelector("[data-widget-state=empty]")).toBeInTheDocument();
    expect(container.querySelector("[data-slot=chart]")).not.toBeInTheDocument();
  });

  it("shows loading and error states", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<ChartCard {...base} type="line" data={[]} status="loading" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<ChartCard {...base} type="line" data={[]} status="error" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows an action", () => {
    render(<ChartCard {...base} type="line" data={data} action={<button type="button">Range</button>} />);
    expect(screen.getByRole("button", { name: "Range" })).toBeInTheDocument();
  });
});
