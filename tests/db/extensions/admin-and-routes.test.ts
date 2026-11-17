/**
 * An extension's Admin pages and API routes in a console (feature 012, US5, tasks T049 and T051, FR-008, FR-023,
 * research R8 and R9): its Admin page is served in a platform group and is not found without its action; its route is
 * served before the platform's route groups, authorized like a platform route and refused for a `change` action without
 * a license; its provisioning route reaches the provisioning API; and a route clashing with the platform, or an Admin
 * item naming an undeclared action, stops the console from starting.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { defineExtension } from "../../../src/server/extensions/define-extension.ts";
import { testCertificate } from "../../extensions/certificates.ts";
import { TEST_PROVISIONING_TOKEN, testExtension } from "../../extensions/test-extension.ts";
import { builtInRole, worlds } from "../authz/helpers.ts";
import { createTestConsole, resolveAs, signedIn, type TestConsole, testModules } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const DAY = 86_400_000;

describe("an extension's Admin pages and routes", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;
  beforeAll(async () => {
    setup = createTestConsole(database(), testModules(), { extensions: [testExtension] });
    await setup.cp.authz.syncBuiltIns();
  });

  async function personWith(role: string) {
    const org = await make.org();
    const signed = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole(role), user: signed.userId });
    return { org, ...signed };
  }

  it("serves its Admin page in the Security group, and not found without its action", async () => {
    const admin = await personWith("platform:security-admin");
    const allowed = await resolveAs(setup, admin.person, `/${admin.org.slug}/admin/security/test-settings`);
    expect(allowed).toMatchObject({ outcome: "allowed" });
    const other = await personWith("platform:user-admin");
    const refused = await resolveAs(setup, other.person, `/${other.org.slug}/admin/security/test-settings`);
    expect(refused.outcome).toBe("not-found");
  });

  it("serves its route before the platform's, refusing a change without a license", async () => {
    const admin = await personWith("platform:security-admin");
    const put = () => admin.person.request("/api/core-platform/v1/testext/settings", { method: "PUT", json: {} });
    expect((await put()).status).toBe(404);
    // A billing grant names the extension's feature like a paid module.
    await setup.cp.licensing.grant({
      orgId: String(admin.org.id),
      moduleId: "test-enterprise",
      endsAt: new Date(Date.now() + 100 * DAY),
    });
    await expect(
      setup.cp.licensing.grant({ orgId: String(admin.org.id), moduleId: "not-a-feature" }),
    ).rejects.toThrow();
    const licensed = await put();
    expect(licensed.status).toBe(200);
    expect(await licensed.json()).toEqual({ changed: true });
  });

  it("refuses a change made with a session cookie from another site", async () => {
    const admin = await personWith("platform:security-admin");
    const forged = await setup.cp.api.PUT(
      new Request("http://localhost:3100/api/core-platform/v1/testext/settings", {
        method: "PUT",
        headers: { cookie: admin.person.headers().get("cookie") ?? "", origin: "https://elsewhere.example" },
        body: "{}",
      }),
    );
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ error: "forbidden_origin" });
  });

  it("provisions a member through its own route", async () => {
    const org = await make.org();
    const user = await make.user();
    const post = (token: string | null) =>
      setup.cp.api.POST(
        new Request("http://localhost:3100/api/core-platform/v1/test-provisioning/users", {
          method: "POST",
          headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ orgId: String(org.id), userId: String(user.id) }),
        }),
      );
    expect((await post(null)).status).toBe(401);
    expect((await post(TEST_PROVISIONING_TOKEN)).status).toBe(201);
    const [member] = await database().query(
      "select managed_by from core_platform.org_members where org_id = $1 and user_id = $2",
      [org.id, user.id],
    );
    expect(member).toEqual({ managed_by: "testext:route" });
    const [record] = await database().query("select action from core_platform.audit_log where org_id = $1", [org.id]);
    expect(record).toEqual({ action: "platform:testext:member-provisioned" });
  });

  it("refuses a route that clashes with the platform's, and an Admin item with an undeclared action", () => {
    const clashing = defineExtension({
      id: "clash",
      version: "1.0.0",
      certificate: testCertificate({ id: "clash" }),
      routes: [{ method: "GET", path: "/org/tenant", handle: async () => new Response(null) }],
    });
    expect(() => createTestConsole(database(), testModules(), { extensions: [clashing] })).toThrow(
      'extension "clash": the route GET /org/tenant is also declared by the platform',
    );
    const undeclared = defineExtension({
      id: "undeclared",
      version: "1.0.0",
      certificate: testCertificate({ id: "undeclared" }),
      admin: [
        {
          group: "security",
          path: "nothing",
          label: "Nothing",
          action: "platform:nothing:read",
          unlicensed: "upgrade",
          load: async () => ({ default: () => null }),
        },
      ],
    });
    expect(() => createTestConsole(database(), testModules(), { extensions: [undeclared] })).toThrow(
      'the Admin item "Nothing" requires platform:nothing:read, which nothing declares',
    );
  });
});
