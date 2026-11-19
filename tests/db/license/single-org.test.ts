/**
 * Licensing a single-org installation (feature 013, task T014, FR-010): the one org's paid modules come from the
 * installation's license key, with the org's own key and billing grants still applying on top, and its License page
 * shows them at the address without the org.
 */
import { describe, expect, it } from "vitest";

import { addLicenseKey, licenseView } from "../../../src/server/license/keys-store.ts";
import { builtInRole, resolveAs, signedIn } from "../console/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { DAY_MS, licenseWorld } from "./helpers.ts";

describe("licensing a single-org installation", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const world = licenseWorld(database, { orgMode: "single" });

  let only: Awaited<ReturnType<ReturnType<typeof world>["org"]>> | undefined;
  const theOrg = async () => {
    only ??= await world().org();
    return only;
  };

  it("licenses the one org from the installation key, with its own key and grants on top", async () => {
    const w = world();
    expect(w.setup.cp.orgMode).toBe("single");
    const { org, asOwner } = await theOrg();
    await make.insert("licenses", {
      id: "0190d1a0-0000-7000-8000-000000000013",
      org_id: null,
      key: await w.keyFor(null),
      license_id: "lic_single",
      customer: "Example Corp",
      edition: "pro",
      starts_at: new Date(),
      ends_at: new Date(Date.now() + 365 * DAY_MS),
      claims: {},
    });
    await make.entitlement(org.id, { module_id: "compliance" });
    let view = await licenseView(asOwner());
    expect(view.modules.find((module) => module.moduleId === "reports")?.sources).toEqual(["installation-key"]);
    expect(view.modules.find((module) => module.moduleId === "compliance")?.sources).toEqual(["subscription"]);

    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
    view = await licenseView(asOwner());
    expect(view.keys.map((key) => key.scope).sort()).toEqual(["installation", "org"]);
    expect(view.modules.find((module) => module.moduleId === "reports")?.sources).toContain("org-key");
  });

  it("serves the License page without the org in the address", async () => {
    const w = world();
    const { org } = await theOrg();
    // The license world's people are made in storage; sign an Org Owner in to the console.
    const person = await signedIn(w.setup, [org.id]);
    await make.roleAssignment({
      org_id: org.id,
      role_id: builtInRole("platform:org-owner"),
      principal_type: "user",
      user_id: person.userId,
    });
    const page = await resolveAs(w.setup, person.person, "/admin/general/license");
    expect(page).toMatchObject({ outcome: "allowed", shell: { org: { base: "" } } });
  });
});
