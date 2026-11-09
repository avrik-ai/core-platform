// @vitest-environment node

import { describe, expect, it } from "vitest";

import { evaluatePairs } from "../../src/tools/brand-check/contrast.ts";
import { parseThemeCss } from "../../src/tools/brand-check/parse.ts";
import { CONTRAST_PAIRS, TOKEN_NAMES } from "../../src/tools/brand-check/tokens.ts";
import { readFileSync } from "node:fs";

const css = readFileSync("src/ui/styles/globals.css", "utf8");
const contract = readFileSync("specs/001-monorepo-design-system/contracts/theme-tokens.md", "utf8");
const theme = parseThemeCss(css);

/** Reads token names from the contract's Tokens table, expanding `--chart-1` to `--chart-5`. */
function contractTokens() {
  const table = contract.slice(contract.indexOf("## Tokens"), contract.indexOf("## Required contrast"));
  const names = new Set([...table.matchAll(/`(--[a-z0-9-]+)`/g)].map((match) => match[1]));
  for (let i = 1; i <= 5; i++) names.add(`--chart-${i}`);
  return [...names].sort();
}

describe("default theme contrast", () => {
  for (const mode of ["light", "dark"] as const) {
    it(`passes every required pair in ${mode} mode`, () => {
      const failures = evaluatePairs(theme[mode], CONTRAST_PAIRS).filter((result) => !result.passes);
      expect(failures).toEqual([]);
    });
  }

  it("covers every row of the contract's contrast table", () => {
    const section = contract.slice(contract.indexOf("## Required contrast"), contract.indexOf("## `core-platform"));
    const rows = section.split("\n").filter((line) => /^\| `/.test(line));
    for (const row of rows) {
      const [foreground, background, minimum] = row.split("|").slice(1, 4);
      const min = Number(minimum);
      const expandForeground = foreground.includes(" to ")
        ? [1, 2, 3, 4, 5].map((i) => `chart-${i}`)
        : [foreground.replaceAll(/[` ]/g, "")];
      const backgrounds = [...background.matchAll(/`([a-z-]+)`/g)].map((match) => match[1]);
      for (const fg of expandForeground) {
        for (const bg of backgrounds) {
          expect(CONTRAST_PAIRS).toContainEqual({ foreground: fg, background: bg, minimum: min });
        }
      }
    }
  });
});

describe("token contract", () => {
  it("lists exactly the tokens in the contract", () => {
    expect([...TOKEN_NAMES].sort()).toEqual(contractTokens());
  });

  it("defines every token in globals.css", () => {
    const defined = new Set(Object.keys(theme.light).map((name) => `--${name}`));
    for (const match of css.matchAll(/^@theme \{([^}]*)\}/gm)) {
      for (const declared of match[1].matchAll(/(--[a-z0-9-]+):/g)) defined.add(declared[1]);
    }
    expect([...defined].sort()).toEqual([...TOKEN_NAMES].sort());
  });

  it("gives every color token a dark value", () => {
    for (const name of TOKEN_NAMES) {
      if (["--radius", "--spacing", "--font-sans", "--font-mono"].includes(name)) continue;
      expect(theme.dark[name.slice(2)], name).toBeDefined();
    }
  });
});
