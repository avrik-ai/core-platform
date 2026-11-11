// @vitest-environment node

import { describe, expect, it } from "vitest";

import { type BrandFinding, checkBrandConfig, runBrandCheck } from "../../src/tools/brand-check/check.ts";
import { readFileSync } from "node:fs";

const defaults = readFileSync("src/ui/styles/globals.css", "utf8");
const check = (css: string, allowContrastFailures = false) => runBrandCheck({ css, defaults, allowContrastFailures });

const failing = ":root { --primary: oklch(0.64 0.17 36.44); --primary-foreground: oklch(1 0 0); }";

describe("runBrandCheck", () => {
  it("passes an empty brand, because the defaults apply", () => {
    expect(check("").exitCode).toBe(0);
  });

  it("warns about an unknown token and exits 0", () => {
    const result = check(":root { --not-a-token: red; }");
    expect(result.exitCode).toBe(0);
    expect(result.findings).toContainEqual(expect.objectContaining({ severity: "warning", token: "--not-a-token" }));
  });

  it("warns about --spacing and exits 0", () => {
    const result = check(":root { --spacing: 0.3rem; }");
    expect(result.exitCode).toBe(0);
    expect(result.findings).toContainEqual(expect.objectContaining({ severity: "warning", token: "--spacing" }));
  });

  it.each(["--shadow-sm", "--tracking-normal", "--font-serif"])("reports %s as info and exits 0", (token) => {
    const result = check(`:root { ${token}: 1px; }`);
    expect(result.exitCode).toBe(0);
    expect(result.findings).toContainEqual(expect.objectContaining({ severity: "info", token }));
  });

  it("exits 1 on a contrast failure and names the pair and mode", () => {
    const result = check(failing);
    expect(result.exitCode).toBe(1);
    expect(result.findings).toContainEqual(
      expect.objectContaining({ severity: "error", foreground: "primary-foreground", background: "primary" }),
    );
    expect(result.findings.some((finding) => finding.mode === "light")).toBe(true);
  });

  it("exits 0 with --allow-contrast-failures but still reports them", () => {
    const result = check(failing, true);
    expect(result.exitCode).toBe(0);
    expect(result.findings.some((finding) => finding.severity === "error")).toBe(true);
  });

  it("evaluates a partial brand against the defaults", () => {
    const isPrimaryInLight = (finding: BrandFinding) =>
      finding.foreground === "primary-foreground" && finding.mode === "light";
    // A dark primary stays readable against the default light foreground.
    expect(check(":root { --primary: oklch(0.205 0 0); }").findings.filter(isPrimaryInLight)).toEqual([]);
    // A dark foreground fails against the default dark primary.
    expect(check(":root { --primary-foreground: oklch(0.25 0 0); }").findings.filter(isPrimaryInLight)).toHaveLength(1);
  });

  it("applies a :root override in dark mode unless .dark sets its own, as the CSS cascade does", () => {
    const onlyRoot = check(":root { --primary: oklch(0.205 0 0); --primary-foreground: oklch(0.25 0 0); }");
    expect(onlyRoot.findings).toContainEqual(
      expect.objectContaining({ foreground: "primary-foreground", mode: "dark" }),
    );

    const withDark = check(
      ":root { --primary: oklch(0.205 0 0); --primary-foreground: oklch(0.985 0 0); } .dark { --primary: oklch(0.205 0 0); --primary-foreground: oklch(0.25 0 0); }",
    );
    expect(withDark.findings).toContainEqual(
      expect.objectContaining({ foreground: "primary-foreground", mode: "dark" }),
    );
    expect(
      withDark.findings.filter((finding) => finding.foreground === "primary-foreground" && finding.mode === "light"),
    ).toEqual([]);
  });

  it.each([":root", '[data-brand="x"]', ':root[data-brand="x"]'])("reads light tokens from %s", (selector) => {
    const result = check(`${selector} { --primary: oklch(0.64 0.17 36.44); --primary-foreground: oklch(1 0 0); }`);
    expect(
      result.findings.some((finding) => finding.mode === "light" && finding.foreground === "primary-foreground"),
    ).toBe(true);
  });

  it.each([".dark", '.dark:root[data-brand="x"]', ':root[data-brand="x"].dark'])(
    "reads dark tokens from %s",
    (selector) => {
      const result = check(`${selector} { --primary-foreground: oklch(0.3 0 0); --primary: oklch(0.3 0 0); }`);
      expect(
        result.findings.some((finding) => finding.mode === "dark" && finding.foreground === "primary-foreground"),
      ).toBe(true);
      expect(
        result.findings.some((finding) => finding.mode === "light" && finding.foreground === "primary-foreground"),
      ).toBe(false);
    },
  );

  it("exits 2 on a file it can't parse", () => {
    const result = check(":root { --primary: oklch(0.5 0 0)");
    expect(result.exitCode).toBe(2);
    expect(result.findings[0]).toMatchObject({ severity: "error" });
  });
});

describe("checkBrandConfig (feature 007)", () => {
  const exists = (path: string) => path === "/brand/logo.svg";

  it("passes a brand whose files, fonts, links and email color are all fine", () => {
    const findings = checkBrandConfig({
      brand: {
        logo: { light: "/brand/logo.svg" },
        fonts: { sans: "Inter" },
        links: { docs: "https://docs.example.com", support: "/support" },
        email: { color: "#1d4ed8" },
      },
      css: ":root { --font-sans: Inter, sans-serif; }",
      exists,
    });
    expect(findings).toEqual([]);
  });

  it("reports a missing file, an unset font variable, a bad link and an email color white text can't read", () => {
    const findings = checkBrandConfig({
      brand: {
        favicon: "/brand/favicon.svg",
        fonts: { mono: "JetBrains Mono" },
        links: { terms: "http://example.com/terms" },
        email: { color: "#fde047" },
      },
      css: "",
      exists,
    });
    expect(findings.map((finding) => finding.severity)).toEqual(["error", "warning", "error", "error"]);
    expect(findings.map((finding) => finding.message).join(" ")).toMatch(
      /favicon[\s\S]*--font-mono[\s\S]*terms[\s\S]*#fde047/,
    );
  });
});
