/**
 * The unavailable screen's variants (feature 009, tasks T040, T046 and T056, FR-020 to FR-023, FR-032): the module's
 * own upgrade text and link, the brand's sales link without one, "ask your admins" without either, the license link
 * for managers only, the renewal screen's date, and the seat screen naming who can help.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  ModuleNotIncludedScreen,
  ModuleUnavailableScreen,
} from "../../../src/platform/shell/module-unavailable-screen.tsx";

const base = { module: "reports", label: "Reports", description: "Usage reports." };

describe("ModuleUnavailableScreen", () => {
  it("shows the module's own text and link on the upgrade screen, and the license link only when given", () => {
    const { container, rerender } = render(
      <ModuleUnavailableScreen
        {...base}
        upgrade={{ text: "See every App's use.", href: "https://example.com/reports", label: "See plans" }}
        salesHref="https://example.com/sales"
      />,
    );
    expect(container.querySelector("[data-testid=module-not-included]")?.getAttribute("data-variant")).toBe("upgrade");
    expect(screen.getByText("Reports isn't included in your org's plan")).toBeInTheDocument();
    expect(screen.getByText("See every App's use.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "https://example.com/reports");
    expect(screen.queryByRole("link", { name: "Manage license" })).toBeNull();
    rerender(<ModuleUnavailableScreen {...base} manageHref="/demo/admin/general/license" />);
    expect(screen.getByRole("link", { name: "Manage license" })).toHaveAttribute("href", "/demo/admin/general/license");
  });

  it("falls back to the brand's sales link, then to asking the org's admins", () => {
    const { rerender } = render(<ModuleUnavailableScreen {...base} salesHref="https://example.com/sales" />);
    expect(screen.getByRole("link", { name: "Learn more" })).toHaveAttribute("href", "https://example.com/sales");
    rerender(<ModuleUnavailableScreen {...base} admins={[{ name: "Ana" }, { name: "Bo" }]} />);
    expect(screen.getByText("Ask Ana or Bo about adding Reports.")).toBeInTheDocument();
    rerender(<ModuleUnavailableScreen {...base} />);
    expect(screen.getByText("Ask your org's admins about adding Reports.")).toBeInTheDocument();
  });

  it("says when the license ended, and that the data is kept, on the renewal screen", () => {
    render(<ModuleUnavailableScreen {...base} variant="renew" endedAt="2026-10-01T00:00:00.000Z" />);
    expect(screen.getByText("The Reports license has ended")).toBeInTheDocument();
    expect(screen.getByText("The license ended on October 1, 2026.")).toBeInTheDocument();
    expect(screen.getByText("Your Reports data is kept, and nothing has been deleted.")).toBeInTheDocument();
  });

  it("names up to 5 Org Owners on the no-seat screen, and explains the App limit", () => {
    const owners = ["A", "B", "C", "D", "E", "F"].map((name) => ({ name }));
    const { rerender } = render(<ModuleUnavailableScreen {...base} variant="no-seat" admins={owners} />);
    expect(screen.getByText("Ask A, B, C, D or E to assign you a seat.")).toBeInTheDocument();
    rerender(<ModuleUnavailableScreen {...base} variant="over-limit" />);
    expect(screen.getByText("Reports is over its App limit in this App")).toBeInTheDocument();
  });

  it("keeps ModuleNotIncludedScreen as the upgrade variant", () => {
    const { container } = render(<ModuleNotIncludedScreen module="reports" label="Reports" />);
    expect(container.querySelector("[data-variant=upgrade]")).not.toBeNull();
  });
});
