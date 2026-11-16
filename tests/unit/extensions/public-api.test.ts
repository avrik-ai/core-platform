// @vitest-environment node
/**
 * The test extension uses only core-platform's public entry points (feature 012, contracts/extensions.md), as the
 * enterprise edition must (its constitution, EE-I). If it needs an internal module, the extension API is missing an
 * export, and this test says which file asked for it.
 */

import { describe, expect, it } from "vitest";

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const directory = resolve(import.meta.dirname, "../../extensions");
const ENTRY = /^\.\.\/\.\.\/src\/(ui|platform|server|db|api)\/index(\.tsx?)?$/;

describe("the test extension's imports", () => {
  it("reach core-platform only through its entry points", () => {
    const internal: string[] = [];
    for (const file of readdirSync(directory).filter((name) => /\.tsx?$/.test(name))) {
      const text = readFileSync(join(directory, file), "utf8");
      for (const match of text.matchAll(/from\s+"([^"]+)"/g)) {
        const target = match[1] as string;
        if (target.startsWith("../../src/") && !ENTRY.test(target)) internal.push(`${file}: ${target}`);
      }
    }
    expect(internal).toEqual([]);
  });
});
