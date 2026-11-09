// @vitest-environment node

import { describe, expect, it } from "vitest";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const sources = (dir: string) => walk(dir).filter((file) => /\.tsx?$/.test(file));
const importsOf = (text: string) =>
  [...text.matchAll(/(?:from\s+|import\s+|import\()["']([^"']+)["']/g)].map((match) => match[1]);

/** Follows relative imports from an entry file and returns every bare package it reaches. */
function reachablePackages(entry: string) {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of importsOf(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) {
        packages.add(spec);
        continue;
      }
      const base = resolve(dirname(file), spec);
      const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );
      if (target) visit(target);
    }
  };
  visit(entry);
  return packages;
}

describe("entry point boundaries", () => {
  it("./db has no React in its import graph", () => {
    const packages = reachablePackages("src/db/index.ts");
    expect([...packages].filter((name) => name === "react" || name.startsWith("react-") || name === "next")).toEqual(
      [],
    );
  });

  it("./db uses extensionless relative imports, which products' tsconfig accepts", () => {
    for (const file of sources("src/db")) {
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        if (spec.startsWith(".")) expect(spec, file).not.toMatch(/\.tsx?$/);
      }
    }
  });

  it("./db imports nothing from the UI", () => {
    for (const file of sources("src/db")) {
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        expect(spec, file).not.toMatch(/(^|\/)ui(\/|$)|@avrik\/core-platform\/ui/);
      }
    }
  });

  it("./server imports server-only in every module", () => {
    for (const file of sources("src/server")) {
      expect(importsOf(readFileSync(file, "utf8")), file).toContain("server-only");
    }
  });

  it("./ui imports nothing from the other entry points", () => {
    for (const file of sources("src/ui")) {
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        expect(spec, file).not.toMatch(/@avrik\/core-platform\/(platform|server|db)/);
        if (spec.startsWith(".")) {
          const target = resolve(dirname(file), spec);
          expect(target, file).toContain(resolve("src/ui"));
        }
      }
    }
  });

  it("the barrel names its exports, because `export *` makes every page load every component", () => {
    expect(readFileSync("src/ui/index.ts", "utf8")).not.toMatch(/^export \*/m);
  });

  it("the barrel exports every inherited component file", () => {
    const barrel = readFileSync("src/ui/index.ts", "utf8");
    for (const file of readdirSync("src/ui/components")) {
      expect(barrel, file).toContain(`./components/${file.replace(/\.tsx$/, "")}"`);
    }
  });
});
