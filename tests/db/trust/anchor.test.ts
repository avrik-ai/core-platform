/**
 * Heads anchored outside the database: an instance with no memory of its own reads them, and then refuses a database
 * put back from an older copy; an accepted restore starts them again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import {
  anchoredCounters,
  forgetPublishedHeads,
  HEAD_EVENT,
  publishHeads,
  seedFromAnchor,
} from "../../../src/server/trust/anchor.ts";
import { acceptRestore, behindKeys } from "../../../src/server/trust/repair.ts";
import { databaseIdentity, seenFile } from "../../../src/server/trust/seen.ts";
import { factories } from "../factories.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("anchored heads", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const db = () => database().db as unknown as CorePlatformDatabase;
  const folder = mkdtempSync(join(tmpdir(), "core-platform-anchor-"));
  const file = join(folder, "heads.jsonl");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** As an instance that has just started on an empty disk: it remembers nothing. */
  async function forget() {
    const keys = await testTrust.keys();
    seenFile().replace(keys, await databaseIdentity(db()), {});
  }

  it("write every counter once, then only what changed, to the log, the file and the product's anchor", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const logged: string[] = [];
    const anchored: string[] = [];
    const options = {
      file,
      log: (line: string) => logged.push(line),
      anchor: (line: string) => void anchored.push(line),
    };
    forgetPublishedHeads(db());
    const first = await publishHeads(db(), keys, options);
    expect(first).toBeGreaterThan(0);
    expect(logged).toEqual(anchored);
    expect(readFileSync(file, "utf8").trim().split("\n")).toEqual(logged);
    expect(JSON.parse(logged[0] as string)).toMatchObject({ event: HEAD_EVENT, v: 1 });
    const identity = await databaseIdentity(db());
    const [state] = await database().query<{ seq: string }>(
      "select seq from core_platform.authz_versions where key = $1",
      [`org:${org.id}`],
    );
    expect(anchoredCounters(keys, identity, logged.join("\n"))[`org:${org.id}`]).toBe(Number(state?.seq));
    // Nothing changed: nothing more is written. One change: one counter.
    expect(await publishHeads(db(), keys, options)).toBe(0);
    await make.team(org.id);
    expect(await publishHeads(db(), keys, options)).toBe(1);
    // A head never holds a record's contents.
    expect(logged.join("\n")).not.toContain(String(org.name));
  });

  it("let an instance with no memory notice a database put back from an older copy", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    await make.team(org.id);
    forgetPublishedHeads(db());
    await publishHeads(db(), keys, { file, log: () => undefined });
    // The database goes back to before the org's last change, and the instance starts on an empty disk.
    await database().tamper("update core_platform.authz_versions set seq = seq - 1 where key = $1", [`org:${org.id}`], {
      triggersOff: true,
    });
    await forget();
    expect(await behindKeys(db(), keys)).toEqual([]);
    expect(await seedFromAnchor(db(), keys, file)).toBeGreaterThan(0);
    expect((await behindKeys(db(), keys)).map((entry) => entry.key)).toEqual([`org:${org.id}`]);

    // The operator restored it on purpose and accepts it: the heads start again from what the database has now.
    vi.stubEnv("CORE_PLATFORM_ANCHOR_FILE", file);
    await acceptRestore(db(), keys, "an operator");
    expect(await behindKeys(db(), keys)).toEqual([]);
    await forget();
    await seedFromAnchor(db(), keys);
    expect(await behindKeys(db(), keys)).toEqual([]);
    rmSync(folder, { recursive: true, force: true });
  });
});
