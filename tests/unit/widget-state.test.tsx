import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { WidgetState } from "../../src/ui/widgets/widget-state";

describe("WidgetState", () => {
  it("shows its content when ready", () => {
    render(<WidgetState>Content</WidgetState>);
    expect(screen.getByText("Content")).toBeInTheDocument();
  });

  it("shows a distinct loading state, without the content", () => {
    render(<WidgetState status="loading">Content</WidgetState>);
    expect(screen.getByRole("status")).toHaveAttribute("data-widget-state", "loading");
    expect(screen.queryByText("Content")).not.toBeInTheDocument();
  });

  it("shows a distinct empty state when there's no data", () => {
    const { container } = render(<WidgetState isEmpty>Content</WidgetState>);
    expect(container.querySelector("[data-widget-state=empty]")).toBeInTheDocument();
    expect(screen.queryByText("Content")).not.toBeInTheDocument();
  });

  it("uses the supplied empty message", () => {
    render(
      <WidgetState isEmpty emptyMessage="No events today">
        Content
      </WidgetState>,
    );
    expect(screen.getByText("No events today")).toBeInTheDocument();
  });

  it("shows a distinct error state with its message", () => {
    render(
      <WidgetState status="error" errorMessage="The request timed out">
        Content
      </WidgetState>,
    );
    expect(screen.getByRole("alert")).toHaveAttribute("data-widget-state", "error");
    expect(screen.getByText("The request timed out")).toBeInTheDocument();
  });

  it("offers a retry only when onRetry is set", async () => {
    const { rerender } = render(<WidgetState status="error">Content</WidgetState>);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    const onRetry = vi.fn();
    rerender(
      <WidgetState status="error" onRetry={onRetry}>
        Content
      </WidgetState>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("lets loading and error take priority over empty", () => {
    const { rerender } = render(
      <WidgetState status="loading" isEmpty>
        Content
      </WidgetState>,
    );
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(
      <WidgetState status="error" isEmpty>
        Content
      </WidgetState>,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
