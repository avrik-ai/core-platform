// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  CLEAN_CHECKOUT_TASKS,
  changesAffectPackage,
  JOB_NAMES,
  parseContainerResults,
  selectJobs,
} from "../../scripts/ci-local.ts";

describe("selectJobs", () => {
  it("runs every job by default", () => {
    expect(selectJobs([])).toEqual([...JOB_NAMES]);
  });

  it("runs only the requested jobs, in the standard order", () => {
    expect(selectJobs(["--only=e2e,check,db"])).toEqual(["check", "db", "e2e"]);
    expect(selectJobs(["--only=auth-e2e,go"])).toEqual(["go", "auth-e2e"]);
  });

  it("rejects an unknown job instead of silently skipping it", () => {
    expect(() => selectJobs(["--only=check,typo"])).toThrow(/typo/);
  });
});

describe("parseContainerResults", () => {
  it("reads each job's exit code and duration, ignoring other output", () => {
    const results = parseContainerResults("noise\n::result::consumer 0 90\nmore\n::result::e2e 1 200\n");
    expect(results.get("consumer")).toEqual({ code: 0, seconds: 90 });
    expect(results.get("e2e")).toEqual({ code: 1, seconds: 200 });
  });

  it("treats a job with no result line as missing, so it can't count as passed", () => {
    expect(parseContainerResults("the container crashed\n").get("e2e")).toBeUndefined();
  });
});

describe("changesAffectPackage", () => {
  it.each([
    [["src/ui/index.ts"], true],
    [["bin/cli.ts"], true],
    [["docs/a.md", "src/db/index.ts"], true],
    [["README.md", "scripts/x.ts", "tests/unit/x.test.ts"], false],
    [["srcfoo/a.ts"], false],
    [[], false],
  ])("for %j returns %s", (files, expected) => {
    expect(changesAffectPackage(files)).toBe(expected);
  });
});

describe("the clean-checkout job (feature 007, SC-005)", () => {
  it("expects the platform's and the example module's migrations and seeds, platform first", () => {
    expect([...CLEAN_CHECKOUT_TASKS]).toEqual(["migrate", "migrate-notes", "seed", "seed-example"]);
  });

  it("runs the console end-to-end tests as their own job, and the timings alone in another (T084)", () => {
    expect(JOB_NAMES).toContain("console-e2e");
    expect(JOB_NAMES).toContain("console-timings");
  });
});
