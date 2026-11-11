/**
 * Org accent colors (feature 007, FR-031, research R14). A theme value, so literal colors live here, like the theme
 * files. An org accent applies in light mode: one color rarely reads on both a light and a dark background, so dark mode
 * keeps the product's own accent, which already meets AA. The accent must keep text on it readable (4.5:1) and stand
 * out against the light background (3:1, WCAG 2.2's non-text contrast).
 */
import "server-only";

import { wcagContrast } from "culori";

export const ACCENT_TEXT = { light: "#ffffff", dark: "#0a0a0a" } as const;
export const ACCENT_BACKGROUNDS = { light: "#ffffff", dark: "#0a0a0a" } as const;

/** The text color to use on the accent: white or near-black, whichever reads better. */
export function accentForeground(accent: string): string {
  return wcagContrast(accent, ACCENT_TEXT.light) >= wcagContrast(accent, ACCENT_TEXT.dark)
    ? ACCENT_TEXT.light
    : ACCENT_TEXT.dark;
}

/** Why an accent can't be used, in plain language, or null when it's fine. */
export function accentProblem(accent: string, backgrounds: { light: string; dark: string }): string | null {
  if (wcagContrast(accent, accentForeground(accent)) < 4.5) {
    return "Text on this color wouldn't be readable. Choose a darker or lighter color.";
  }
  if (wcagContrast(accent, backgrounds.light) < 3) {
    return "This color doesn't stand out enough against the page. Choose a stronger color.";
  }
  return null;
}
