// @vitest-environment node
import { describe, expect, it } from "vitest";

import { isScanned, scanSource } from "../../scripts/check-tokens.ts";

describe("scanSource", () => {
  it.each([
    ["a hex color", `const c = "#ff0000";`],
    ["a hex class", `"bg-[#123456]"`],
    ["a palette class", `"bg-red-500"`],
    ["a palette class with a variant", `"dark:text-emerald-400/20"`],
    ["literal white text", `"text-white"`],
    ["literal black background", `"bg-black/10"`],
    ["an arbitrary font", `"font-['Inter']"`],
    ["a font-family declaration", `"font-family: Inter"`],
    ["a literal radius", `"rounded-[3px]"`],
    ["a literal side radius", `"rounded-t-[3px]"`],
    ["literal padding", `"p-[3px]"`],
    ["literal negative margin", `"ml-[-0.3rem]"`],
    ["a literal color function", `"bg-[oklch(0.5_0.1_20)]"`],
    ["a literal rgb color", `const c = "rgb(0, 0, 0)";`],
  ])("fails on %s", (_name, source) => {
    expect(scanSource(source)).not.toEqual([]);
  });

  it.each([
    ["a stroke attribute selector", `"[&_.x[stroke='#ccc']]:stroke-border"`],
    ["a white stroke attribute selector", `"[&_.x[stroke='#fff']]:stroke-transparent"`],
    ["a radius token", `"rounded-[min(var(--radius-md),10px)]"`],
    ["a radius calc", `"rounded-[calc(var(--radius)-3px)]"`],
    ["an inherited radius", `"rounded-[inherit]"`],
    ["a spacing function", `"ml-[calc(--spacing(2)-1px)] gap-[--spacing(var(--gap))]"`],
    ["a token-derived color", `"bg-[oklch(from_var(--primary)_0.93_calc(c*0.5)_h)]"`],
    ["a token class", `"bg-primary text-foreground rounded-lg p-2"`],
    ["a page anchor", `<a href="#">x</a>`],
    ["a font weight", `"font-medium font-[450]"`],
  ])("allows %s", (_name, source) => {
    expect(scanSource(source)).toEqual([]);
  });

  it("reports the line and rule of each finding", () => {
    const findings = scanSource(`const a = 1;\nconst b = "bg-red-500";`);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ line: 2, rule: "palette-class" });
  });
});

describe("isScanned", () => {
  it.each([
    "examples/console/app/page.tsx",
    "examples/modules/notes/views/notes-table.tsx",
    "src/server/console/render.tsx",
  ])("scans %s, so a hex color there is reported (feature 007)", (path) => {
    expect(isScanned(path)).toBe(true);
  });

  it.each([
    "examples/console/brand/second-theme.css",
    "examples/console/brand.ts",
    "examples/modules/notes/brand.ts",
    "src/server/console/brand.ts",
    "examples/README.md",
    "examples/console/.next/dev/static/chunks/app.css",
  ])("leaves out the theme definition or non-source file %s", (path) => {
    expect(isScanned(path)).toBe(false);
  });
});
