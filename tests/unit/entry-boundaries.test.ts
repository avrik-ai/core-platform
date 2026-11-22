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

/** Imports that stay at run time: `import type` and `export type` are erased by the compiler. */
const runtimeImportsOf = (text: string) =>
  importsOf(text.replaceAll(/\b(?:import|export)\s+type\s[\s\S]*?from\s+["'][^"']+["']/g, ""));

/** Follows relative imports from an entry file and returns every bare package it reaches. */
function reachablePackages(entry: string, read: (text: string) => string[] = importsOf) {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of read(readFileSync(file, "utf8"))) {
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
        expect(spec, file).not.toMatch(/(^|\/)ui(\/|$)|@avrik-ai\/core-platform\/ui/);
      }
    }
  });

  it("./server imports server-only in every module", () => {
    for (const file of sources("src/server")) {
      expect(importsOf(readFileSync(file, "utf8")), file).toContain("server-only");
    }
  });

  it("the module system and the shell import nothing from ./server or ./db at run time (feature 007)", () => {
    for (const file of [...sources("src/platform/module"), ...sources("src/platform/shell")]) {
      for (const spec of runtimeImportsOf(readFileSync(file, "utf8"))) {
        expect(spec, file).not.toMatch(/@avrik-ai\/core-platform\/(server|db)|^server-only$/);
        if (spec.startsWith(".")) {
          const target = resolve(dirname(file), spec);
          expect(target.startsWith(resolve("src/server")), `${file} imports ${spec}`).toBe(false);
          expect(target.startsWith(resolve("src/db")), `${file} imports ${spec}`).toBe(false);
        }
      }
    }
  });

  it("./platform never reaches server-only, so client components can import it (feature 007)", () => {
    expect(
      [...reachablePackages("src/platform/index.ts", runtimeImportsOf)].filter((name) => name === "server-only"),
    ).toEqual([]);
  });

  it("the console's server modules import server-only (feature 007)", () => {
    const files = sources("src/server/console");
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(importsOf(readFileSync(file, "utf8")), file).toContain("server-only");
  });

  it("the license modules import server-only, and the license screens import nothing from ./server (feature 009)", () => {
    const server = sources("src/server/license");
    expect(server.length).toBeGreaterThan(8);
    for (const file of server) expect(importsOf(readFileSync(file, "utf8")), file).toContain("server-only");
    for (const file of sources("src/platform/license")) {
      for (const spec of runtimeImportsOf(readFileSync(file, "utf8"))) {
        expect(spec, file).not.toMatch(/@avrik-ai\/core-platform\/(server|db)|^server-only$/);
        if (spec.startsWith("."))
          expect(resolve(dirname(file), spec).startsWith(resolve("src/server")), file).toBe(false);
      }
    }
  });

  it("./extensions reaches no React, Next.js, UI or console code, so extension commands bundle it alone", () => {
    const packages = [...reachablePackages("src/extensions/index.ts", runtimeImportsOf)];
    expect(
      packages.filter((name) => /^(react|react-dom|next)(\/|$)/.test(name) || name.startsWith("@base-ui")),
    ).toEqual([]);
    // Package names, without subpaths such as drizzle-orm/pg-core.
    const names = new Set(packages.filter((name) => !name.startsWith("node:")).map((name) => name.split("/")[0]));
    expect([...names].sort()).toEqual(["drizzle-orm", "server-only", "uuid", "zod"]);
  });

  it("./ui imports nothing from the other entry points", () => {
    for (const file of sources("src/ui")) {
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        expect(spec, file).not.toMatch(/@avrik-ai\/core-platform\/(platform|server|db)/);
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
