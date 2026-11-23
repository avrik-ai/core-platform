// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  CLEAN_CHECKOUT_TASKS,
  changesAffectPackage,
  JOB_NAMES,
  PYTHON_IMAGES,
  parseContainerResults,
  portProblems,
  preflightProblems,
  pythonJobScript,
  requiredTools,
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

describe("the python job and the preflight (feature 010, T007)", () => {
  it("runs on both supported Pythons", () => {
    expect(JOB_NAMES).toContain("python");
    expect([...PYTHON_IMAGES]).toEqual(["python:3.12-slim", "python:3.13-slim"]);
  });

  it("checks, tests, then times alone, licenses, builds and installs the wheel with each extra", () => {
    const script = pythonJobScript();
    const order = [
      "uv==0.13.0",
      "uv sync --locked",
      "ruff check",
      "ruff format --check",
      "pyright",
      'pytest -m "not performance"',
      "pytest -m performance",
      "check_licenses.py",
      "uv build",
      "import_smoke.py",
    ].map((step) => script.indexOf(step));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(script).toMatch(/for extra in none fastapi grpc otel/);
  });

  it("needs Go for go, and uv 0.13.0 for python, db and release", () => {
    expect(requiredTools(["check"])).toEqual([]);
    expect(requiredTools(["go", "python"])).toEqual(["go", "uv"]);
    expect(requiredTools(["db"])).toEqual(["uv"]);
    expect(preflightProblems(["go"], { go: null, uv: null })).toEqual(["Go isn't installed; install Go 1.26 or later"]);
    expect(preflightProblems(["python"], { go: null, uv: null })[0]).toMatch(/uv isn't installed/);
    expect(preflightProblems(["python"], { go: null, uv: "uv 0.12.1 (x)" })[0]).toMatch(/uv 0.13.0 is required/);
    expect(preflightProblems(["db", "go"], { go: "go version go1.26.1", uv: "uv 0.13.0 (abc)" })).toEqual([]);
  });

  it("refuses at the start when clean-checkout's ports are in use, naming the fix", () => {
    expect(portProblems(["clean-checkout"], [5432])[0]).toMatch(/^port 5432 is in use.*docker compose stop/);
    expect(portProblems(["clean-checkout"], [3000, 5432])[0]).toMatch(/^ports 3000, 5432 are in use/);
    expect(portProblems(["check", "db"], [5432])).toEqual([]);
    expect(portProblems(["clean-checkout"], [])).toEqual([]);
  });
});
