/**
 * Gate's reasons (feature 007, task T042, FR-017): with the shell's module states, a module action that isn't allowed
 * because its module is off in the App, or not in the org's plan, says so. Without them, nothing changes (feature 004).
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AccessProvider, Gate } from "../../../src/platform/authz/access-provider.tsx";
import { TooltipProvider } from "../../../src/ui/index.ts";

const none = { at: "platform::App:a", allowed: {} };
const modules = {
  notes: { state: "off" as const, label: "Notes" },
  reports: { state: "not-entitled" as const, label: "Reports" },
};

async function reasonFor(action: string, withModules = true) {
  render(
    <TooltipProvider delayDuration={0}>
      <AccessProvider capabilities={none} {...(withModules ? { modules } : {})}>
        <AccessProvider capabilities={none}>
          <Gate action={action}>
            <button type="button">Go</button>
          </Gate>
        </AccessProvider>
      </AccessProvider>
    </TooltipProvider>,
  );
  const button = screen.getByRole("button", { name: "Go" });
  expect(button).toBeDisabled();
  await userEvent.hover(button.parentElement as HTMLElement);
  return (await screen.findAllByText(/./, { selector: "[data-slot=tooltip-content]" }))[0]?.textContent ?? "";
}

describe("Gate with module states", () => {
  it("explains a module that's off in the App, inherited from the shell's provider", async () => {
    expect(await reasonFor("notes:note:create")).toContain("Notes is off in this App");
  });

  it("explains a module that isn't in the org's plan", async () => {
    expect(await reasonFor("reports:report:read")).toContain("Reports isn't included in your org's plan");
  });

  it("keeps feature 004's reason without module states", async () => {
    expect(await reasonFor("notes:note:create", false)).toContain("You don't have permission to do this.");
  });
});
