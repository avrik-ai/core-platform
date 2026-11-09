import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { DateRangeFilter, type DateRangeFilterProps } from "../../src/ui/widgets/date-range-filter/date-range-filter";

const from = new Date(Date.UTC(2026, 0, 5));
const to = new Date(Date.UTC(2026, 0, 12));

describe("DateRangeFilter", () => {
  it("shows a placeholder with no value", () => {
    render(<DateRangeFilter />);
    expect(screen.getByRole("button", { name: "Select dates" })).toBeInTheDocument();
  });

  it("shows the selected range", () => {
    render(<DateRangeFilter value={{ from, to }} />);
    expect(screen.getByRole("button", { name: "Jan 5, 2026 - Jan 12, 2026" })).toBeInTheDocument();
  });

  it("calls onChange with { from, to } when a preset is chosen", async () => {
    const onChange = vi.fn();
    render(<DateRangeFilter onChange={onChange} presets={[{ label: "Last week", range: { from, to } }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Select dates" }));
    await userEvent.click(await screen.findByRole("button", { name: "Last week" }));
    expect(onChange).toHaveBeenCalledWith({ from, to });
  });

  it("calls onChange when days are picked in the calendar", async () => {
    const onChange = vi.fn();
    render(<DateRangeFilter onChange={onChange} value={{ from }} />);
    await userEvent.click(screen.getByRole("button", { name: /Jan 5, 2026/ }));
    const days = await screen.findAllByRole("gridcell", { name: "15" });
    await userEvent.click(days[0]?.querySelector("button") as HTMLButtonElement);
    expect(onChange).toHaveBeenCalled();
    const value = onChange.mock.lastCall?.[0] as { from: Date; to?: Date };
    expect(value.from).toBeInstanceOf(Date);
  });

  it("keeps its own state when uncontrolled", async () => {
    render(<DateRangeFilter presets={[{ label: "Last week", range: { from, to } }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Select dates" }));
    await userEvent.click(await screen.findByRole("button", { name: "Last week" }));
    expect(screen.getByRole("button", { name: "Jan 5, 2026 - Jan 12, 2026" })).toBeInTheDocument();
  });

  it("uses its own types, not react-day-picker's", () => {
    expectTypeOf<NonNullable<DateRangeFilterProps["value"]>>().toEqualTypeOf<{ from: Date; to?: Date | undefined }>();
  });

  it("replaces built-in text through labels", () => {
    render(<DateRangeFilter labels={{ selectDates: "Daten wählen" }} />);
    expect(screen.getByRole("button", { name: "Daten wählen" })).toBeInTheDocument();
  });
});
