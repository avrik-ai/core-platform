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
import { buildEventFixtures, ledgerModule, vaultModule } from "../../authz/event-scenarios.ts";
import { buildFixtures, decideWith, requestInput, scenarioBundle, scenarioIds } from "../../authz/fixtures.ts";
import { COVERAGE, SCENARIOS } from "../../authz/scenarios.ts";
import { testKindsExtension } from "../../extensions/test-extension.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../../../go/authz/testdata/fixtures.json", import.meta.url));
const EVENTS_FILE = fileURLToPath(new URL("../../../go/authz/testdata/events.json", import.meta.url));

describe("shared authorization fixtures", () => {
  // Feature 012: the scenarios' conditions use the test extension's rule kinds.
  const definition = buildDefinition([demoModule], [testKindsExtension]);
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

describe("shared module event fixtures (feature 011)", () => {
  const definition = buildDefinition([demoModule, ledgerModule, vaultModule]);
  const fixtures = buildEventFixtures(definition);

  it("covers every reason a backend can give, and some events that record", () => {
    const reasons = new Set(
      fixtures.cases.flatMap((item) => (item.result.ok ? [] : [item.result.reason.replace(/^details\.[^:]*: /, "")])),
    );
    for (const reason of [
      "an org is required without a caller",
      "the caller is in another org",
      "ledger:entry:delete isn't a declared event",
      "ledger:entry:export needs a resource",
      "ledger::Book isn't a resource type of ledger:entry:export",
      "ledger::Entry needs an App",
      "the resource is in another App",
      "the App isn't in the org",
      "the credential is limited to another App",
      "the module is off in the App",
      "details must be an object",
      "details are larger than 16384 bytes",
      "details are nested more than 5 levels",
      "names must be 1 to 100 characters",
      "the name looks like a secret",
      "the value looks like a credential",
    ]) {
      expect(reasons, reason).toContain(reason);
    }
    expect(fixtures.cases.filter((item) => item.result.ok).length).toBeGreaterThanOrEqual(12);
  });

  it("matches go/authz/testdata/events.json", () => {
    const content = `${JSON.stringify(fixtures, null, 2)}\n`;
    if (process.env.UPDATE_AUTHZ_FIXTURES === "1") writeFileSync(EVENTS_FILE, content);
    expect(readFileSync(EVENTS_FILE, "utf8")).toBe(content);
  });
});
