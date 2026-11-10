/**
 * The client helpers (004 task T028, FR-016): booleans only, a missing action counts as not allowed, and Gate
 * disables rather than hides.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AccessProvider, Can, Gate, useAccess } from "../../../src/platform/authz/access-provider.tsx";
import { TooltipProvider } from "../../../src/ui/index.ts";

const capabilities = { at: "demo::Project:p1", allowed: { "demo:project:read": true, "demo:project:delete": false } };

function Probe() {
  const { can, at } = useAccess();
  return <p>{`${at} read=${can("demo:project:read")} update=${can("demo:project:update")}`}</p>;
}

describe("access helpers", () => {
  it("answers from the capability map, treating missing actions as not allowed", () => {
    render(
      <AccessProvider capabilities={capabilities}>
        <Probe />
      </AccessProvider>,
    );
    expect(screen.getByText("demo::Project:p1 read=true update=false")).toBeTruthy();
  });

  it("renders Can's children or its fallback", () => {
    render(
      <AccessProvider capabilities={capabilities}>
        <Can action="demo:project:read">
          <span>Readable</span>
        </Can>
        <Can action="demo:project:delete" fallback={<span>No delete</span>}>
          <span>Deletable</span>
        </Can>
      </AccessProvider>,
    );
    expect(screen.getByText("Readable")).toBeTruthy();
    expect(screen.getByText("No delete")).toBeTruthy();
    expect(screen.queryByText("Deletable")).toBeNull();
  });

  it("disables a Gate's child when not allowed", () => {
    render(
      <TooltipProvider>
        <AccessProvider capabilities={capabilities}>
          <Gate action="demo:project:delete" reason="Viewers can't delete">
            <button type="button">Delete</button>
          </Gate>
          <Gate action="demo:project:read">
            <button type="button">Open</button>
          </Gate>
        </AccessProvider>
      </TooltipProvider>,
    );
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("denies everything without a provider", () => {
    render(<Probe />);
    expect(screen.getByText(/read=false update=false/)).toBeTruthy();
  });
});
