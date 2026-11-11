// @vitest-environment node
/**
 * Accents in a host console (feature 007, task T055, FR-021, FR-030, research R13): a module's accent is kept only
 * when it reaches 3:1 against the sidebar in light and dark mode; otherwise the host's own sidebar accent is used.
 */
import { describe, expect, it, vi } from "vitest";

import { defineModule } from "../../../src/platform/module/define-module";
import { contrast, moduleAccents } from "../../../src/server/console/brand";
import { defineBrand } from "../../../src/ui/brand/define-brand";
import { fakeModule } from "./helpers";

describe("contrast", () => {
  it("computes the WCAG ratio", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });
});

describe("moduleAccents", () => {
  const brand = defineBrand({ name: "Host" });

  it("keeps an accent that reads on both sidebars", () => {
    const warn = vi.fn();
    const modules = [defineModule(fakeModule("notes", { accent: "#2563eb" }))];
    expect(moduleAccents(modules, brand, warn)).toEqual({ notes: "#2563eb" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops an accent that's too faint on the light or the dark sidebar, and warns", () => {
    const warn = vi.fn();
    const modules = [
      defineModule(fakeModule("pale", { accent: "#fef9c3" })),
      defineModule(fakeModule("dark", { accent: "#111111" })),
      defineModule(fakeModule("none")),
    ];
    expect(moduleAccents(modules, brand, warn)).toEqual({ pale: undefined, dark: undefined, none: undefined });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/pale.*#fef9c3/);
  });

  it("checks against the brand's own sidebar backgrounds when it declares them", () => {
    const darkSidebars = defineBrand({
      name: "Host",
      backgrounds: { sidebarLight: "#1e1b4b", sidebarDark: "#1e1b4b" },
    });
    const modules = [defineModule(fakeModule("bright", { accent: "#fde047" }))];
    expect(moduleAccents(modules, darkSidebars, vi.fn())).toEqual({ bright: "#fde047" });
    expect(moduleAccents(modules, brand, vi.fn())).toEqual({ bright: undefined });
  });
});
