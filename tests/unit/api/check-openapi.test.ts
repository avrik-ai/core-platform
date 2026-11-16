/**
 * The breaking-change check (feature 008, task T050, research R15). The comparison runs oasdiff in Docker, so this
 * test is skipped where Docker isn't available.
 */

import { describe, expect, it } from "vitest";

import { compareDocuments, verdict } from "../../../scripts/check-openapi.ts";
import { spawnSync } from "node:child_process";

const docker = spawnSync("docker", ["info"], { encoding: "utf8" }).status === 0;

const document = (fields: Record<string, unknown>) =>
  JSON.stringify({
    openapi: "3.1.0",
    info: { title: "t", version: "1.0.0" },
    paths: {
      "/apps": {
        get: {
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: { type: "object", properties: fields, required: Object.keys(fields) },
                },
              },
            },
          },
        },
      },
    },
  });

describe("verdict", () => {
  it("lets additions and major changesets through", () => {
    expect(verdict({ breaking: false, output: "" }, "minor")).toBeNull();
    expect(verdict({ breaking: true, output: "removed" }, "major")).toBeNull();
    expect(verdict({ breaking: true, output: "removed" }, "minor")).toMatch(/breaking changes/);
  });

  it("lets breaking changes through before the first release (feature 012)", () => {
    expect(verdict({ breaking: true, output: "removed" }, "minor", true)).toBeNull();
    expect(verdict({ breaking: true, output: "removed" }, "minor", false)).toMatch(/breaking changes/);
  });
});

describe.skipIf(!docker)("compareDocuments", () => {
  it("finds a removed response field, and not an added one", () => {
    const base = document({ id: { type: "string" }, name: { type: "string" } });
    expect(compareDocuments(base, document({ id: { type: "string" } })).breaking).toBe(true);
    expect(
      compareDocuments(base, document({ id: { type: "string" }, name: { type: "string" }, slug: { type: "string" } }))
        .breaking,
    ).toBe(false);
  }, 120_000);
});
