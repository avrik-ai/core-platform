/**
 * Feature 007's storage rules (task T016, data-model.md): `orgs.accent_color` holds only lowercase "#rrggbb", and any
 * change to an org's entitlements bumps that org's authorization version, so cached snapshots reload.
 */
import { describe, expect, it } from "vitest";

import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("console storage rules", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const query = (text: string, values: unknown[] = []) => database().query(text, values);
  const orgVersion = async (orgId: unknown) =>
    Number(
      (await query("select version from core_platform.authz_versions where key = $1", [`org:${orgId}`]))[0]?.version ??
        0,
    );

  it.each([null, "#1a2b3c"])("accepts the accent color %j", async (color) => {
    const org = await make.org();
    expect(await outcome(query("update core_platform.orgs set accent_color = $1 where id = $2", [color, org.id]))).toBe(
      "ok",
    );
  });

  it.each(["#ABCDEF", "#abc", "red", "#1a2b3c0", ""])("refuses the accent color %j", async (color) => {
    const org = await make.org();
    expect(await outcome(query("update core_platform.orgs set accent_color = $1 where id = $2", [color, org.id]))).toBe(
      PG.checkViolation,
    );
  });

  it("bumps the org's authorization version when its entitlements change, and no other org's", async () => {
    const org = await make.org();
    const other = await make.org();
    const otherBefore = await orgVersion(other.id);

    let before = await orgVersion(org.id);
    const row = await make.entitlement(org.id, { module_id: "reports" });
    expect(await orgVersion(org.id)).toBeGreaterThan(before);

    before = await orgVersion(org.id);
    await query("update core_platform.entitlements set expires_at = now() + interval '1 day' where id = $1", [row.id]);
    expect(await orgVersion(org.id)).toBeGreaterThan(before);

    before = await orgVersion(org.id);
    await query("delete from core_platform.entitlements where id = $1", [row.id]);
    expect(await orgVersion(org.id)).toBeGreaterThan(before);

    expect(await orgVersion(other.id)).toBe(otherBefore);
  });
});
