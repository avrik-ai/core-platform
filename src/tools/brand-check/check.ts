import { evaluatePairs } from "./contrast.ts";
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
