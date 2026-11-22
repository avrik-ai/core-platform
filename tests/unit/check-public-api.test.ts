// @vitest-environment node

import { describe, expect, it } from "vitest";

import { comparePublicApi, neverReleased } from "../../scripts/check-public-api.ts";

const report = (lines: string[]) => lines.join("\n");
const baseline = {
  reports: {
    ui: report(["export function Button(props: ButtonProps): JSX.Element;", "export type Size = 'sm' | 'lg';"]),
  },
  tokens: ["--primary", "--card"],
};

describe("comparePublicApi", () => {
  it("passes when nothing changed", () => {
    expect(comparePublicApi(baseline, baseline, "none").problems).toEqual([]);
  });

  it("passes an added line with no major changeset", () => {
    const current = {
      ...baseline,
      reports: { ui: `${baseline.reports.ui}\nexport function Card(props: CardProps): JSX.Element;` },
    };
    const result = comparePublicApi(baseline, current, "minor");
    expect(result.problems).toEqual([]);
    expect(result.additions).toHaveLength(1);
  });

  it("fails on a removed line with no major changeset", () => {
    const current = { ...baseline, reports: { ui: "export type Size = 'sm' | 'lg';" } };
    const { problems } = comparePublicApi(baseline, current, "minor");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Button");
  });

  it("fails on a changed line with no major changeset", () => {
    const current = {
      ...baseline,
      reports: { ui: baseline.reports.ui.replace("'sm' | 'lg'", "'sm' | 'md'") },
    };
    expect(comparePublicApi(baseline, current, "patch").problems).toHaveLength(1);
  });

  it("lists a line that only adds values to a union as widened, not removed (feature 011)", () => {
    const current = {
      ...baseline,
      reports: { ui: baseline.reports.ui.replace("'sm' | 'lg'", "'sm' | 'lg' | 'xl'") },
    };
    const result = comparePublicApi(baseline, current, "minor");
    expect(result.problems).toEqual([]);
    expect(result.widened).toEqual(["ui: export type Size = 'sm' | 'lg' | 'xl';"]);
    expect(result.additions).toEqual([]);
    const tuple = { ui: 'export const KINDS: readonly ["a", "b"];' };
    const wider = { ui: 'export const KINDS: readonly ["a", "b", "c"];' };
    expect(
      comparePublicApi({ ...baseline, reports: tuple }, { ...baseline, reports: wider }, "minor").problems,
    ).toEqual([]);
  });

  it("still fails when a union loses a value or the rest of the line changes", () => {
    const narrower = { ...baseline, reports: { ui: baseline.reports.ui.replace("'sm' | 'lg'", "'sm'") } };
    expect(comparePublicApi(baseline, narrower, "minor").problems).toHaveLength(1);
    const renamed = {
      ...baseline,
      reports: { ui: baseline.reports.ui.replace("Size = 'sm' | 'lg'", "Sizes = 'sm' | 'lg' | 'xl'") },
    };
    expect(comparePublicApi(baseline, renamed, "minor").problems).toHaveLength(1);
  });

  it("fails when no changeset exists at all", () => {
    const current = { ...baseline, reports: { ui: "" } };
    expect(comparePublicApi(baseline, current, "none").problems).not.toEqual([]);
  });

  it("passes a removed line with a major changeset", () => {
    const current = { ...baseline, reports: { ui: "export type Size = 'sm' | 'lg';" } };
    expect(comparePublicApi(baseline, current, "major").problems).toEqual([]);
  });

  it("fails on a removed token with no major changeset", () => {
    const current = { ...baseline, tokens: ["--primary"] };
    const { problems } = comparePublicApi(baseline, current, "minor");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("--card");
  });

  it("fails on a renamed token with no major changeset, and passes an added one", () => {
    expect(
      comparePublicApi(baseline, { ...baseline, tokens: ["--primary", "--surface"] }, "minor").problems,
    ).toHaveLength(1);
    expect(
      comparePublicApi(baseline, { ...baseline, tokens: ["--primary", "--card", "--new"] }, "minor").problems,
    ).toEqual([]);
  });

  it("passes a removed token with a major changeset", () => {
    expect(comparePublicApi(baseline, { ...baseline, tokens: ["--primary"] }, "major").problems).toEqual([]);
  });

  it("fails when a whole entry point disappears", () => {
    const { problems } = comparePublicApi(baseline, { ...baseline, reports: {} }, "minor");
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining("Button")]));
  });

  it("ignores comments and blank lines, which aren't API", () => {
    const current = {
      ...baseline,
      reports: { ui: `// a comment\n\n${baseline.reports.ui}\n// (undocumented)` },
    };
    expect(comparePublicApi(baseline, current, "none").problems).toEqual([]);
  });

  it("passes a removed line before the first release, still listing it as removed (feature 012)", () => {
    const current = { ...baseline, reports: { ui: report(["export type Size = 'sm' | 'lg';"]) } };
    const result = comparePublicApi(baseline, current, "minor", true);
    expect(result.problems).toEqual([]);
    expect(result.removed).toEqual([expect.stringContaining("Button")]);
    expect(comparePublicApi(baseline, current, "minor", false).problems).toHaveLength(1);
  });
});

describe("neverReleased", () => {
  it("is true only at 0.0.0 with no release tag", () => {
    expect(neverReleased("0.0.0", [])).toBe(true);
    expect(neverReleased("0.0.0", ["some-other-tag"])).toBe(true);
    expect(neverReleased("0.0.0", ["@avrik-ai/core-platform@0.1.0"])).toBe(false);
    expect(neverReleased("0.0.0", ["go/v0.1.0"])).toBe(false);
    expect(neverReleased("0.1.0", [])).toBe(false);
  });
});
