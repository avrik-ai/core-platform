// @vitest-environment node
/** The Python package's version follows package.json's (feature 010, task T003). */

import { describe, expect, it } from "vitest";

import {
  lockVersion,
  pyprojectVersion,
  pythonVersion,
  withLockVersion,
  withPyprojectVersion,
} from "../../scripts/sync-python-version.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sample = `[project]
name = "avrik-core-platform"
version = "1.2.3"
dependencies = ["httpx"]

[tool.other]
version = "9.9.9"
`;

describe("sync-python-version", () => {
  it("reads the [project] version only", () => {
    expect(pyprojectVersion(sample)).toBe("1.2.3");
    expect(pyprojectVersion('[tool.x]\nversion = "1"\n')).toBeNull();
  });

  it("writes the [project] version and leaves other tables alone", () => {
    const written = withPyprojectVersion(sample, "2.0.0");
    expect(pyprojectVersion(written)).toBe("2.0.0");
    expect(written).toContain('[tool.other]\nversion = "9.9.9"');
  });

  it("spells prereleases the Python way", () => {
    expect(pythonVersion("1.4.0")).toBe("1.4.0");
    expect(pythonVersion("1.4.0-next.2")).toBe("1.4.0rc2");
    expect(() => pythonVersion("latest")).toThrow();
  });

  it("keeps uv.lock's own entry in step, and only that entry", () => {
    const lock = `[[package]]\nname = "anyio"\nversion = "4.0.0"\nsource = { registry = "x" }\n\n[[package]]\nname = "avrik-core-platform"\nversion = "0.0.0"\nsource = { editable = "." }\n`;
    expect(lockVersion(lock)).toBe("0.0.0");
    const written = withLockVersion(lock, "1.2.0");
    expect(lockVersion(written)).toBe("1.2.0");
    expect(written).toContain('name = "anyio"\nversion = "4.0.0"');
    expect(() => withLockVersion("[[package]]", "1.0.0")).toThrow();
  });

  it("matches package.json in this checkout", () => {
    const root = resolve(import.meta.dirname, "../..");
    const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
    expect(pyprojectVersion(readFileSync(resolve(root, "python/pyproject.toml"), "utf8"))).toBe(pythonVersion(version));
    expect(lockVersion(readFileSync(resolve(root, "python/uv.lock"), "utf8"))).toBe(pythonVersion(version));
  });
});
