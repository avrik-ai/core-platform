import { type Color, converter, parse, wcagContrast } from "culori";

import type { ContrastPair } from "./tokens.ts";

export type ThemeTokens = Record<string, string>;
export type PairResult = ContrastPair & { ratio: number | null; passes: boolean };

const toRgb = converter("rgb");

/** Composites a color over an opaque background in sRGB, which is how browsers paint translucent tokens. */
function flatten(color: Color, background: Color) {
  const fg = toRgb(color);
  const bg = toRgb(background);
  const alpha = fg.alpha ?? 1;
  return {
    mode: "rgb" as const,
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

/** Returns the WCAG contrast ratio of two CSS colors in `oklch`, `lab`, hex or similar, or null if unreadable. */
export function contrastRatio(foreground: string, background: string): number | null {
  const fg = parse(foreground);
  const bg = parse(background);
  if (!fg || !bg) return null;
  const opaqueBackground = flatten(bg, { mode: "rgb", r: 1, g: 1, b: 1 });
  return wcagContrast(flatten(fg, opaqueBackground), opaqueBackground);
}

export function evaluatePairs(tokens: ThemeTokens, pairs: readonly ContrastPair[]): PairResult[] {
  return pairs.map((pair) => {
    const foreground = tokens[pair.foreground];
    const background = tokens[pair.background];
    const ratio = foreground && background ? contrastRatio(foreground, background) : null;
    return { ...pair, ratio, passes: ratio !== null && ratio >= pair.minimum };
  });
}
