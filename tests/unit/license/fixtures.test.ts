// @vitest-environment node
/**
 * The shared license fixtures (feature 009 task T011, research R14): `go/licensing/testdata/fixtures.json`, which Go's
 * `license/parity_test.go` checks too, so both runtimes give the same answer for every key (FR-041, SC-002).
 *
 * `UPDATE_LICENSE_FIXTURES=1 pnpm test tests/unit/license/fixtures.test.ts` signs every case with a fresh in-memory
 * key pair, writes the file and discards the private keys. Without the variable, it checks the committed file.
 */

import { describe, expect, it } from "vitest";

import { type LicenseCheck, verifyLicense } from "../../../src/server/license/verify.ts";
import { claims, createTestSigner, tamper } from "../../support/license-signer.ts";
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../../../go/licensing/testdata/fixtures.json", import.meta.url);
const DAY = 86_400;
const NOW = new Date("2027-01-01T00:00:00.000Z");
const S = NOW.getTime() / 1000;
const ORG = "6f1c2d8e-4b7a-4c1e-9d0f-2a3b4c5d6e7f";
const OTHER_ORG = "1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const INSTALLATION = "0b8e3f8a-5d4c-4a3b-8c2d-1e0f9a8b7c6d";

type Options = { module: string; orgId?: string; installationId?: string; now: string };
type Expected =
  | (Omit<Extract<LicenseCheck, { licensed: true }>, "endsAt" | "nextStageAt"> & {
      endsAt: string;
      nextStageAt: string;
    })
  | Extract<LicenseCheck, { licensed: false }>;
type Case = { name: string; token: string; options: Options; expected: Expected };
type Fixtures = { publicJwks: { keys: Record<string, unknown>[] }; cases: Case[] };

const json = (check: LicenseCheck): Expected =>
  check.licensed
    ? { ...check, endsAt: check.endsAt.toISOString(), nextStageAt: check.nextStageAt.toISOString() }
    : check;

async function generate(): Promise<Fixtures> {
  const signer = await createTestSigner({ kid: "test-fixtures" });
  const unknown = await createTestSigner({ kid: "test-unknown" });
  const base = (overrides = {}) =>
    claims({
      jti: "lic_fixture",
      sub: "cus_fixture",
      customer: "Fixture Corp",
      scope: { org: ORG },
      edition: "enterprise",
      modules: { reports: { seats: 5, apps: 2 }, compliance: {} },
      iat: S - 400 * DAY,
      nbf: S - 400 * DAY,
      exp: S + 100 * DAY,
      ...overrides,
    });
  const at = (offsetSeconds: number) => new Date((S + offsetSeconds) * 1000).toISOString();
  const opts = (overrides: Partial<Options> = {}): Options => ({
    module: "reports",
    orgId: ORG,
    now: NOW.toISOString(),
    ...overrides,
  });
  const raw: Omit<Case, "expected">[] = [];
  const add = (name: string, token: string, options: Options = opts()) => raw.push({ name, token, options });

  add("valid, active", await signer.sign(base()));
  add("valid, unlimited module", await signer.sign(base()), opts({ module: "compliance" }));
  add("module not covered", await signer.sign(base()), opts({ module: "forecast" }));
  add("unknown signer", await unknown.sign(base()));
  add("tampered", tamper(await signer.sign(base())));
  add("tampered and ended", tamper(await signer.sign(base({ exp: S - 60 * DAY }))));
  add("wrong org", await signer.sign(base()), opts({ orgId: OTHER_ORG }));
  add(
    "installation key, matching",
    await signer.sign(base({ scope: { installation: INSTALLATION } })),
    opts({ orgId: undefined, installationId: INSTALLATION }),
  );
  add(
    "installation key, wrong installation",
    await signer.sign(base({ scope: { installation: INSTALLATION } })),
    opts({ orgId: undefined, installationId: OTHER_ORG }),
  );
  add("not yet valid", await signer.sign(base({ nbf: S + DAY, exp: S + 10 * DAY })));
  add("clock tolerance, 4 minutes ahead", await signer.sign(base({ nbf: S + 240 })));
  add("clock tolerance, 6 minutes ahead", await signer.sign(base({ nbf: S + 360 })));
  add("malformed, wrong typ", await signer.sign(base(), { header: { typ: "JWT" } }));
  add("malformed, grace_days 366", await signer.sign(base({ grace_days: 366 })));
  add("malformed, read_only_days -1", await signer.sign(base({ read_only_days: -1 })));
  add("malformed, no modules", await signer.sign(base({ modules: {} })));
  add("malformed, not a token", "not.a-token");
  // Stage boundaries, for a key ending at NOW + 0 offsets.
  const ending = await signer.sign(base({ exp: S }));
  const boundaries: [string, number][] = [
    ["active, just before expiring", -30 * DAY - 1],
    ["expiring", -30 * DAY],
    ["expiring, just before the end", -1],
    ["grace", 0],
    ["grace, just before read-only", 14 * DAY - 1],
    ["read-only", 14 * DAY],
    ["read-only, just before locked", 44 * DAY - 1],
    ["ended, at locked", 44 * DAY],
  ];
  for (const [name, offset] of boundaries) add(`stage: ${name}`, ending, opts({ now: at(offset) }));
  const custom = await signer.sign(base({ exp: S, grace_days: 0, read_only_days: 3 }));
  add("custom lengths: no grace", custom, opts({ now: at(0) }));
  add("custom lengths: locked after 3 days", custom, opts({ now: at(3 * DAY) }));
  const maximum = await signer.sign(base({ exp: S, grace_days: 365, read_only_days: 365 }));
  add("custom lengths: 365 days of grace", maximum, opts({ now: at(364 * DAY) }));

  const cases: Case[] = [];
  for (const item of raw) cases.push({ ...item, expected: await expectedFor(item, signer.publicJwks) });
  return { publicJwks: signer.publicJwks, cases };
}

async function expectedFor(item: Omit<Case, "expected">, publicJwks: Fixtures["publicJwks"]): Promise<Expected> {
  const { module, orgId, installationId, now } = item.options;
  return json(
    await verifyLicense(item.token, { module, orgId, installationId, now: new Date(now), testKeys: publicJwks }),
  );
}

describe("shared license fixtures", () => {
  it("match verifyLicense for every case", async () => {
    if (process.env.UPDATE_LICENSE_FIXTURES === "1") {
      writeFileSync(FILE, `${JSON.stringify(await generate(), null, 2)}\n`);
    }
    const fixtures = JSON.parse(readFileSync(FILE, "utf8")) as Fixtures;
    expect(fixtures.cases.length).toBeGreaterThan(25);
    for (const item of fixtures.cases) {
      expect({ name: item.name, result: await expectedFor(item, fixtures.publicJwks) }).toEqual({
        name: item.name,
        result: item.expected,
      });
    }
    // Every refusal reason and every stage appears at least once.
    const outcomes = new Set(
      fixtures.cases.map((item) => (item.expected.licensed ? item.expected.stage : item.expected.reason)),
    );
    for (const outcome of [
      "malformed",
      "unknown-signer",
      "invalid-signature",
      "wrong-scope",
      "not-yet-valid",
      "ended",
      "module-not-covered",
      "active",
      "expiring",
      "grace",
      "read-only",
    ])
      expect(outcomes).toContain(outcome);
  });

  it("holds no private key", () => {
    const text = readFileSync(FILE, "utf8");
    expect(text).not.toMatch(/"d"\s*:/);
  });
});
