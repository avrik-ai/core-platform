/**
 * The console's brand on the server (feature 007, research R13 and R14): feature 003's email options from the brand,
 * and the contrast checks for module and org accents. Brand colors are theme definitions, so this file holds literal
 * colors, like the theme files (scripts/check-tokens.ts).
 */
import "server-only";

import { wcagContrast } from "culori";

import type { Module } from "../../platform/module/define-module";
import type { Brand } from "../../ui/brand/define-brand";
import type { BrandEmailOptions } from "../auth/emails";

/** Feature 003's email options from the console's brand (contracts/brand.md, "Where each element appears"). */
export function brandEmailOptions(brand: Brand, baseURL: string): BrandEmailOptions {
  const logo = brand.logo?.light;
  return {
    name: brand.email?.fromName ?? brand.name,
    ...(brand.email?.color ? { primaryColor: brand.email.color } : {}),
    ...(brand.email?.footer ? { footer: brand.email.footer } : {}),
    ...(brand.fonts?.sans ? { fontFamily: `"${brand.fonts.sans}", system-ui, sans-serif` } : {}),
    ...(logo ? { logoUrl: new URL(logo, baseURL).toString() } : {}),
  };
}

/** The platform's default sidebar backgrounds (the --sidebar tokens), for checking accents when a brand sets none. */
export const DEFAULT_BACKGROUNDS = {
  light: "#ffffff",
  dark: "#0a0a0a",
  sidebarLight: "#fafafa",
  sidebarDark: "#171717",
} as const;

/** The WCAG contrast ratio between two colors. */
export function contrast(a: string, b: string): number {
  return wcagContrast(a, b);
}

/**
 * Each module's accent for its nav entry (FR-030, research R13), kept only when it reaches 3:1 against the sidebar in
 * both modes. Otherwise the entry uses the host's own sidebar accent, and a warning names the module.
 */
export function moduleAccents(
  modules: readonly Module[],
  brand: Brand,
  warn: (message: string) => void = console.warn,
): Record<string, string | undefined> {
  const light = brand.backgrounds?.sidebarLight ?? DEFAULT_BACKGROUNDS.sidebarLight;
  const dark = brand.backgrounds?.sidebarDark ?? DEFAULT_BACKGROUNDS.sidebarDark;
  const accents: Record<string, string | undefined> = {};
  for (const module of modules) {
    const accent = module.accent;
    if (!accent) {
      accents[module.id] = undefined;
      continue;
    }
    if (contrast(accent, light) >= 3 && contrast(accent, dark) >= 3) {
      accents[module.id] = accent;
      continue;
    }
    accents[module.id] = undefined;
    warn(
      `[core-platform] module "${module.id}" has the accent ${accent}, which doesn't reach 3:1 against the sidebar in light and dark mode; its nav entry uses the console's sidebar accent instead.`,
    );
  }
  return accents;
}
