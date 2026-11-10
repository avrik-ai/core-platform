/**
 * Shared fixtures (004 task T012, FR-039, research R16): generates go/authz/testdata/fixtures.json from the scenarios
 * when UPDATE_AUTHZ_FIXTURES=1, otherwise checks the file is current, and checks every case with the TypeScript
 * engine. The Go helper and the Python example check the same file.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadCedar } from "../../../src/server/authz/engine.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";
import { indexBundle } from "../../../src/server/authz/snapshot.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { buildFixtures, decideWith, requestInput, scenarioBundle, scenarioIds } from "../../authz/fixtures.ts";
import { COVERAGE, SCENARIOS } from "../../authz/scenarios.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../../../go/authz/testdata/fixtures.json", import.meta.url));

describe("shared authorization fixtures", () => {
  const definition = buildDefinition([demoModule]);
  beforeAll(async () => {
    await loadCedar();
  });

  it("covers every R16 coverage item", () => {
    const covered = new Set(SCENARIOS.flatMap((scenario) => scenario.covers));
    expect(COVERAGE.filter((item) => !covered.has(item))).toEqual([]);
  });

  for (const scenario of SCENARIOS) {
    it(`decides "${scenario.name}" as expected`, () => {
      const snapshot = indexBundle(scenarioBundle(definition, scenario));
      const ids = scenarioIds(scenario);
      for (const request of scenario.requests) {
        const outcome = decideWith(snapshot, requestInput(scenario, request));
        expect({ name: request.name, decision: outcome.decision }).toEqual({
          name: request.name,
          decision: request.expect,
        });
        if (request.by) {
          const expected = request.by
            .map((ref) => {
              const [set, index] = ref.split("#") as [string, string];
              return ids.policy(set, Number(index));
            })
            .sort();
          expect({ name: request.name, policies: outcome.policies }).toEqual({
            name: request.name,
            policies: expected,
          });
        }
      }
    });
  }

  it("matches go/authz/testdata/fixtures.json", () => {
    const content = `${JSON.stringify(buildFixtures(definition, SCENARIOS), null, 2)}\n`;
    if (process.env.UPDATE_AUTHZ_FIXTURES === "1") {
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, content);
    }
    expect(readFileSync(FILE, "utf8")).toBe(content);
  });
});
