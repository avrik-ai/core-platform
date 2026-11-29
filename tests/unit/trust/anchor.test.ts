// @vitest-environment node

import { describe, expect, it } from "vitest";

import { anchoredCounters, HEAD_EVENT, readHead, signHead } from "../../../src/server/trust/anchor";
import { generateInstallationKey, parseKeyring } from "../../../src/server/trust/keys";
import { KeyCache } from "../../../src/server/trust/seal";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key";

const keys = new KeyCache(parseKeyring(TEST_MASTER_KEY, "test"));
const DATABASE = "installation-1/app";

describe("heads", () => {
  it("are signed by the console, for one database, and hold only counters", () => {
    const head = signHead(keys, DATABASE, { "org:a": 4, "audit:install": 2 });
    expect(head).toMatchObject({ event: HEAD_EVENT, v: 1, database: DATABASE, keyVersion: 1 });
    const line = JSON.stringify(head);
    expect(readHead(keys, DATABASE, line)?.counters).toEqual({ "org:a": 4, "audit:install": 2 });
    // Another database's head, a changed one, and one signed with a key this installation doesn't have.
    expect(readHead(keys, "installation-2/app", line)).toBeNull();
    expect(readHead(keys, DATABASE, line.replace('"org:a":4', '"org:a":1'))).toBeNull();
    expect(readHead(keys, DATABASE, JSON.stringify({ ...head, accepted: true }))).toBeNull();
    const stranger = new KeyCache([generateInstallationKey(1)]);
    expect(readHead(keys, DATABASE, JSON.stringify(signHead(stranger, DATABASE, { "org:a": 9 })))).toBeNull();
    expect(readHead(keys, DATABASE, "not json")).toBeNull();
  });

  it("add up to the highest counter each key reached, among the lines that are heads", () => {
    const lines = [
      "2026-11-28T10:00:00Z some other log line",
      JSON.stringify(signHead(keys, DATABASE, { "org:a": 4, "org:b": 7 })),
      // As a log pipeline writes it, with its own prefix.
      `2026-11-28T10:05:00Z console-1 ${JSON.stringify(signHead(keys, DATABASE, { "org:a": 6 }))}`,
      JSON.stringify(signHead(keys, DATABASE, { "org:b": 5 })),
      JSON.stringify({ event: HEAD_EVENT, v: 1, database: DATABASE, counters: { "org:a": 99 }, signature: "forged" }),
    ];
    expect(anchoredCounters(keys, DATABASE, lines.join("\n"))).toEqual({ "org:a": 6, "org:b": 7 });
  });

  it("start again from a restore an operator accepted", () => {
    const lines = [
      JSON.stringify(signHead(keys, DATABASE, { "org:a": 9, "org:b": 7 })),
      JSON.stringify(signHead(keys, DATABASE, { "org:a": 3 }, { accepted: true })),
      JSON.stringify(signHead(keys, DATABASE, { "org:b": 2 })),
    ];
    expect(anchoredCounters(keys, DATABASE, lines.join("\n"))).toEqual({ "org:a": 3, "org:b": 2 });
  });
});
