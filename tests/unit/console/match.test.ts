// @vitest-environment node
import { describe, expect, it } from "vitest";

import { compilePattern, matchPath, patternsClash, pickMatch } from "../../../src/platform/module/match";

const match = (pattern: string, path: string) => matchPath(compilePattern(pattern), path.split("/").filter(Boolean));

describe("compilePattern and matchPath (feature 007, research R7)", () => {
  it("matches literal segments exactly", () => {
    expect(match("notes", "notes")).toEqual({});
    expect(match("notes/new", "notes/new")).toEqual({});
    expect(match("notes", "notebooks")).toBeNull();
  });

  it("captures a [param] segment", () => {
    expect(match("notes/[id]", "notes/123")).toEqual({ id: "123" });
  });

  it("captures one or more segments with a final [...rest]", () => {
    expect(match("files/[...rest]", "files/a")).toEqual({ rest: ["a"] });
    expect(match("files/[...rest]", "files/a/b/c")).toEqual({ rest: ["a", "b", "c"] });
    expect(match("files/[...rest]", "files")).toBeNull();
  });

  it("doesn't match extra or missing segments", () => {
    expect(match("notes/[id]", "notes/1/edit")).toBeNull();
    expect(match("notes/[id]", "notes")).toBeNull();
  });

  it("decodes params", () => {
    expect(match("notes/[id]", "notes/a%20b")).toEqual({ id: "a b" });
    expect(match("files/[...rest]", "files/x%2Fy/z")).toEqual({ rest: ["x/y", "z"] });
  });

  it("treats a segment that can't be decoded as no match", () => {
    expect(match("notes/[id]", "notes/%E0%A4%A")).toBeNull();
  });

  it.each([
    ["[...rest] anywhere but last", "files/[...rest]/edit"],
    ["an empty pattern", ""],
    ["an uppercase literal", "Notes"],
    ["a param without a name", "notes/[]"],
    ["the same param twice", "a/[id]/b/[id]"],
    ["a leading slash", "/notes"],
  ])("refuses %s", (_case, pattern) => {
    expect(() => compilePattern(pattern)).toThrow();
  });
});

describe("patternsClash", () => {
  const clash = (a: string, b: string) => patternsClash(compilePattern(a), compilePattern(b));

  it("reports two patterns that match the same paths", () => {
    expect(clash("notes/[id]", "notes/[slug]")).toBe(true);
    expect(clash("notes", "notes")).toBe(true);
    expect(clash("files/[...a]", "files/[...b]")).toBe(true);
  });

  it("doesn't report patterns where a literal wins, or that never match the same path", () => {
    expect(clash("notes/new", "notes/[id]")).toBe(false);
    expect(clash("notes/[id]", "files/[id]")).toBe(false);
    expect(clash("files/[id]", "files/[...rest]")).toBe(false);
    expect(clash("notes", "notes/[id]")).toBe(false);
  });
});

describe("pickMatch", () => {
  it("prefers literals over params, and params over a rest segment", () => {
    const patterns = ["notes/[id]", "notes/new", "notes/[...rest]"].map(compilePattern);
    expect(pickMatch(patterns, ["notes", "new"])?.pattern.source).toBe("notes/new");
    expect(pickMatch(patterns, ["notes", "7"])?.pattern.source).toBe("notes/[id]");
    expect(pickMatch(patterns, ["notes", "7", "x"])?.pattern.source).toBe("notes/[...rest]");
    expect(pickMatch(patterns, ["other"])).toBeNull();
  });
});
