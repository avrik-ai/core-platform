// @vitest-environment node

import { describe, expect, it } from "vitest";

import { checkCatalog } from "../../scripts/check-catalog.ts";
import type { CatalogEntry } from "../../src/ui/catalog/types.ts";

const entry: CatalogEntry = {
  slug: "button",
  name: "Button",
  kind: "component",
  category: "actions",
  summary: "Triggers an action.",
  exports: ["Button"],
  options: [],
  examples: [{ title: "Default" }],
};

const valid = {
  entries: [entry],
  barrelExports: ["Button"],
  exampleKeys: ["button/Default"],
};

const rules = (input: Parameters<typeof checkCatalog>[0]) => checkCatalog(input).map((problem) => problem.rule);

describe("checkCatalog", () => {
  it("passes a complete catalog", () => {
    expect(checkCatalog(valid)).toEqual([]);
  });

  it("fails on a barrel export with no entry", () => {
    expect(rules({ ...valid, barrelExports: ["Button", "Card"] })).toContain("export-without-entry");
  });

  it.each(["useIsMobile", "SidebarProvider", "ThemeProvider", "BrandProvider", "BrandLogo", "defineBrand", "useBrand"])(
    "allows %s with no entry",
    (name) => {
      expect(checkCatalog({ ...valid, barrelExports: ["Button", name] })).toEqual([]);
    },
  );

  it("fails on an entry naming a missing export", () => {
    expect(rules({ ...valid, entries: [{ ...entry, exports: ["Button", "Gone"] }] })).toContain("missing-export");
  });

  it("fails on an entry with no exports", () => {
    expect(rules({ ...valid, entries: [{ ...entry, exports: [] }] })).toContain("no-exports");
  });

  it("fails on a duplicate slug", () => {
    expect(rules({ ...valid, entries: [entry, entry] })).toContain("duplicate-slug");
  });

  it("fails on a slug that isn't kebab-case", () => {
    expect(rules({ ...valid, entries: [{ ...entry, slug: "Button" }] })).toContain("invalid-slug");
  });

  it("fails on an empty summary", () => {
    expect(rules({ ...valid, entries: [{ ...entry, summary: " " }] })).toContain("empty-summary");
  });

  it("fails on an entry with no examples", () => {
    expect(rules({ ...valid, entries: [{ ...entry, examples: [] }] })).toContain("no-examples");
  });

  it("fails on an example with no playground component", () => {
    expect(rules({ ...valid, exampleKeys: [] })).toContain("missing-example");
  });

  it("fails on a playground component with no catalog example", () => {
    expect(rules({ ...valid, exampleKeys: ["button/Default", "button/Other"] })).toContain("unknown-example");
  });

  it("fails on a declared variant with no example", () => {
    const entries = [
      { ...entry, variants: ["default", "outline"], examples: [{ title: "Default", variant: "default" }] },
    ];
    expect(rules({ ...valid, entries })).toContain("variant-without-example");
  });

  it("fails on a widget without all three states", () => {
    const entries = [
      {
        ...entry,
        kind: "widget" as const,
        examples: [{ title: "Default" }, { title: "Loading", states: ["loading" as const] }],
      },
    ];
    const problems = rules({ ...valid, entries, exampleKeys: ["button/Default", "button/Loading"] });
    expect(problems.filter((rule) => rule === "widget-state-missing")).toHaveLength(2);
  });
});
