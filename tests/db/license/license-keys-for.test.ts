/** The keys covering an org, for paid modules' own verification (feature 009 task T063, research R12). */
import { describe, expect, it } from "vitest";

import { snapshotFor } from "../../../src/server/authz/access.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { addLicenseKey, licenseKeysFor } from "../../../src/server/license/keys-store.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { DAY_MS, licenseWorld } from "./helpers.ts";

describe("licenseKeysFor", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);

  it("returns the org's and the installation's key texts, as the bundle's licenseKeys does", async () => {
    const w = world();
    const { org, asOwner, asAdmin } = await w.org();
    expect(await licenseKeysFor(asOwner())).toEqual([]);
    const orgKey = await w.keyFor(org.id);
    await addLicenseKey(asOwner(), { key: orgKey });
    const installationKey = await w.keyFor(null);
    await make.insert("licenses", {
      id: "0190d1a0-0000-7000-8000-0000000000bb",
      org_id: null,
      key: installationKey,
      license_id: "lic_inst",
      customer: "Example Corp",
      edition: "pro",
      starts_at: new Date(),
      ends_at: new Date(Date.now() + 365 * DAY_MS),
      claims: {},
    });
    try {
      // Needs no action: any member's access can read it, as backends read the bundle.
      expect(await licenseKeysFor(asAdmin())).toEqual([orgKey, installationKey]);
      const snapshot = await snapshotFor(authzInternalsOf(w.setup.cp.authz), String(org.id));
      expect(snapshot.bundle.licenseKeys).toEqual([orgKey, installationKey]);
    } finally {
      await database().query("delete from core_platform.licenses where org_id is null");
    }
  });
});
