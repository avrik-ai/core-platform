import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { KpiCard } from "../../src/ui/widgets/kpi-card/kpi-card";

describe("KpiCard", () => {
  it("shows a label and formatted number", () => {
    render(<KpiCard label="Active users" value={1234567890} />);
    expect(screen.getByText("Active users")).toBeInTheDocument();
    expect(screen.getByTestId("kpi-value")).toHaveTextContent("1,234,567,890");
    expect(screen.getByTestId("kpi-value")).toHaveClass("tabular-nums");
  });

  it("shows a string value as is", () => {
    render(<KpiCard label="Revenue" value="$1,250.00" />);
    expect(screen.getByTestId("kpi-value")).toHaveTextContent("$1,250.00");
  });

  it("keeps a zero value rather than treating it as empty", () => {
    render(<KpiCard label="Errors" value={0} />);
    expect(screen.getByTestId("kpi-value")).toHaveTextContent("0");
  });

  it("shows the empty state for a null value", () => {
    const { container } = render(<KpiCard label="Revenue" value={null} />);
    expect(container.querySelector("[data-widget-state=empty]")).toBeInTheDocument();
    expect(screen.queryByTestId("kpi-value")).not.toBeInTheDocument();
    expect(screen.getByText("Revenue")).toBeInTheDocument();
  });

  it.each([
    ["up", "Up"],
    ["down", "Down"],
    ["flat", "No change"],
  ] as const)("shows %s direction by icon and text, not just color", (direction, text) => {
    const { container } = render(<KpiCard label="Users" value={5} change={{ value: "12.5%", direction }} />);
    expect(screen.getByText("12.5%")).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(container.querySelector("[data-slot=badge] svg")).toBeInTheDocument();
  });

  it("handles a negative change", () => {
    render(<KpiCard label="Users" value={5} change={{ value: "-20%", direction: "down", sentiment: "negative" }} />);
    expect(screen.getByText("-20%")).toBeInTheDocument();
  });

  it("hides the change area when there's no comparison, without moving the value", () => {
    const { container } = render(<KpiCard label="Users" value={5} />);
    expect(container.querySelector("[data-slot=badge]")).not.toBeInTheDocument();
    expect(screen.getByTestId("kpi-value").previousElementSibling).toBeNull();
  });

  it("shows loading and error states with the label still visible", () => {
    const { rerender } = render(<KpiCard label="Users" value={5} status="loading" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("Users")).toBeInTheDocument();
    rerender(<KpiCard label="Users" value={5} status="error" errorMessage="Failed" />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Users")).toBeInTheDocument();
  });

  it("shows a footnote", () => {
    render(<KpiCard label="Users" value={5} footnote="Last 30 days" />);
    expect(screen.getByText("Last 30 days")).toBeInTheDocument();
  });
});
