import { contrastRatio, evaluatePairs } from "./contrast.ts";
import { parseThemeCss } from "./parse.ts";
import { CONTRAST_PAIRS, TOKEN_NAMES } from "./tokens.ts";

export type BrandFinding = {
  severity: "error" | "warning" | "info";
  message: string;
  token?: string;
  mode?: "light" | "dark";
  foreground?: string;
  background?: string;
  ratio?: number | null;
  minimum?: number;
};

export type BrandCheckResult = { exitCode: 0 | 1 | 2; findings: BrandFinding[] };

export type BrandCheckInput = {
  css: string;
  /** The platform's default stylesheet, whose tokens apply wherever the brand sets none. */
  defaults: string;
  allowContrastFailures?: boolean;
};

const KNOWN_TOKENS = new Set<string>(TOKEN_NAMES);
const NOT_APPLIED = /^--(?:shadow|tracking|letter-spacing|font-serif)/;

function tokenFindings(names: Iterable<string>): BrandFinding[] {
  const findings: BrandFinding[] = [];
  for (const name of new Set(names)) {
    const token = `--${name}`;
    if (token === "--spacing") {
      findings.push({
        severity: "warning",
        token,
        message: "--spacing changes the layout's density. Brands change colors and logos, not the layout.",
      });
    } else if (NOT_APPLIED.test(token)) {
      findings.push({ severity: "info", token, message: `${token} isn't applied by this version of the platform.` });
    } else if (!KNOWN_TOKENS.has(token)) {
      findings.push({ severity: "warning", token, message: `${token} isn't a platform token, so nothing uses it.` });
    }
  }
  return findings;
}

/**
 * Checks a brand's CSS file against the token contract. Tokens merge in cascade order: every selector here has
 * equal or higher specificity than the defaults and comes later, so a brand's `:root` values also apply in dark
 * mode unless its `.dark` block sets its own.
 */
export function runBrandCheck({ css, defaults, allowContrastFailures = false }: BrandCheckInput): BrandCheckResult {
  let brand: ReturnType<typeof parseThemeCss>;
  try {
    brand = parseThemeCss(css);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { exitCode: 2, findings: [{ severity: "error", message: `Could not parse the file: ${reason}` }] };
  }
  const base = parseThemeCss(defaults);
  const themes = {
    light: { ...base.light, ...brand.light },
    dark: { ...base.light, ...base.dark, ...brand.light, ...brand.dark },
  };

  const findings = tokenFindings([...Object.keys(brand.light), ...Object.keys(brand.dark)]);
  let contrastFailed = false;
  for (const mode of ["light", "dark"] as const) {
    for (const result of evaluatePairs(themes[mode], CONTRAST_PAIRS)) {
      if (result.passes) continue;
      contrastFailed = true;
      const ratio = result.ratio === null ? "unreadable" : result.ratio.toFixed(2);
      findings.push({
        severity: "error",
        mode,
        foreground: result.foreground,
        background: result.background,
        ratio: result.ratio,
        minimum: result.minimum,
        message: `${mode}: ${result.foreground} on ${result.background} is ${ratio}, and needs ${result.minimum}.`,
      });
    }
  }
  return { exitCode: contrastFailed && !allowContrastFailures ? 1 : 0, findings };
}

/** What checkBrandConfig reads: a brand's config (as defineBrand takes it) and where its public files live. */
export type BrandConfigInput = {
  brand: {
    name?: string;
    logo?: { light?: string; dark?: string; mark?: string };
    favicon?: string;
    fonts?: { sans?: string; mono?: string };
    email?: { color?: string };
    links?: Record<string, string | undefined>;
  };
  /** The brand's theme CSS, where `--font-sans` and `--font-mono` should be set for the fonts it names. */
  css: string;
  /** Whether a public path such as "/brand/logo.svg" exists. Absolute URLs aren't checked. */
  exists(path: string): boolean;
};

/** Feature 007's brand fields (contracts/brand.md, "core-platform brand check"). */
export function checkBrandConfig({ brand, css, exists }: BrandConfigInput): BrandFinding[] {
  const findings: BrandFinding[] = [];
  const files = [
    ["favicon", brand.favicon],
    ["light logo", brand.logo?.light],
    ["dark logo", brand.logo?.dark],
    ["mark", brand.logo?.mark],
  ] as const;
  for (const [label, path] of files) {
    if (path?.startsWith("/") && !exists(path)) {
      findings.push({ severity: "error", message: `The ${label} ${path} isn't in the public folder.` });
    }
  }
  for (const [kind, name] of Object.entries(brand.fonts ?? {})) {
    if (name && !new RegExp(`--font-${kind}\\s*:`).test(css)) {
      findings.push({
        severity: "warning",
        message: `The brand names the ${kind} font "${name}", but its CSS doesn't set --font-${kind}; load it with next/font.`,
      });
    }
  }
  for (const [key, href] of Object.entries(brand.links ?? {})) {
    if (!href) continue;
    let valid = href.startsWith("/") && !href.startsWith("//");
    if (!valid) {
      try {
        valid = new URL(href).protocol === "https:";
      } catch {
        valid = false;
      }
    }
    if (!valid) findings.push({ severity: "error", message: `The ${key} link ${href} isn't an https: URL or a path.` });
  }
  const color = brand.email?.color;
  if (color) {
    const ratio = contrastRatio("#ffffff", color);
    if (ratio === null || ratio < 4.5) {
      findings.push({
        severity: "error",
        message: `The email color ${color} gives white text a contrast of ${ratio === null ? "unreadable" : ratio.toFixed(2)}, and needs 4.5.`,
        ratio,
        minimum: 4.5,
      });
    }
  }
  return findings;
}
