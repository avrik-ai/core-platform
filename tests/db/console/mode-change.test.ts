/**
 * Moving a single-org installation to multi-org (feature 013, task T037, FR-003, SC-004): the same database restarted in
 * multi-org mode keeps every record, its people keep their access, credentials keep working, and addresses gain the org.
 */
import { describe, expect, it, vi } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { startConsole } from "../../../src/server/console/start.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestConsole, resolveAs, signedIn } from "./helpers.ts";

const TABLES = ["orgs", "org_members", "apps", "roles", "role_assignments", "api_keys", "audit_log", "teams"];
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("changing a single-org installation to multi-org", () => {
  const database = migratedDatabase();
  const make = factories(database);

  const counts = async () =>
    Object.fromEntries(
      await Promise.all(
        TABLES.map(async (table) => [
          table,
          Number((await database().query<{ n: string }>(`select count(*) as n from core_platform.${table}`))[0]?.n),
        ]),
      ),
    );

  it("keeps every record, access and credential, and only changes the addresses", async () => {
    const single = createTestConsole(database(), undefined, { orgMode: "single" });
    await single.cp.authz.syncBuiltIns();
    await startConsole(consoleInternalsOf(single.cp), log());
    const org = await make.org({ slug: "solo" });
    const owner = await signedIn(single, [org.id]);
    await make.roleAssignment({
      org_id: org.id,
      role_id: builtInRole("platform:org-owner"),
      principal_type: "user",
      user_id: owner.userId,
    });
    expect((await owner.person.post("/api/core-platform/v1/apps", { name: "Sales", slug: "sales" })).status).toBe(201);
    expect((await owner.person.post("/api/core-platform/v1/org/teams", { name: "Ops" })).status).toBe(201);
    const { token } = await createPersonalToken(
      { db: internalsOf(single.cp.auth).environment.db, baseURL: BASE_URL },
      {
        userId: owner.userId,
        orgId: String(org.id),
        name: "Mode change",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    const withToken = (cp: typeof single.cp) =>
      cp.api.GET(
        new Request(`${BASE_URL}/api/core-platform/v1/org/settings`, { headers: { authorization: `Bearer ${token}` } }),
      );
    expect((await withToken(single.cp)).status).toBe(200);
    expect(await resolveAs(single, owner.person, "/admin/general")).toMatchObject({ outcome: "allowed" });
    const before = await counts();

    const multi = createTestConsole(database(), undefined, { orgMode: "multi" });
    await startConsole(consoleInternalsOf(multi.cp), log());
    // Starting records the mode; nothing else changes.
    expect(await counts()).toEqual(before);
    expect(
      (await database().query<{ org_mode: string }>("select org_mode from core_platform.installation_settings"))[0],
    ).toEqual({ org_mode: "multi" });
    expect(await resolveAs(multi, owner.person, "/solo/admin/general")).toMatchObject({
      outcome: "allowed",
      shell: { org: { base: "/solo" } },
    });
    expect(await resolveAs(multi, owner.person, "/solo/sales/home")).toMatchObject({ outcome: "allowed" });
    expect(await resolveAs(multi, owner.person, "/")).toEqual({ outcome: "redirect", to: "/solo" });
    expect((await withToken(multi.cp)).status).toBe(200);
  });
});
