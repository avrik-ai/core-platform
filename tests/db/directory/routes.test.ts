/**
 * Every directory route (005 task T066; FR-027, FR-031, SC-006): a member without the action gets 404 from each, a
 * cross-site request with a session cookie is refused, responses aren't cached, and an audit sweep checks that the
 * mutating routes record their actions.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, builtInRole, createTestDirectory, type TestDirectory, worlds } from "./helpers.ts";

/** Routes a member with no roles may use: their own records, and a list that's checked item by item. */
const OPEN_TO_MEMBERS = new Set(["GET /apps", "GET /me/apps", "GET /me/home"]);
/** Routes that aren't org routes: the person's own, joining, and public ones (constitution Principle II v1.4.0). */
const IDENTITY =
  /^(GET|POST|PUT|PATCH|DELETE) \/(me\/(profile|preferences|tokens|access|organization|orgs|leave)|invitations|images|orgs)/;

describe("directory routes", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  const tokenFor = async (userId: unknown, orgId: unknown) =>
    (
      await createPersonalToken(
        { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
        {
          userId: String(userId),
          orgId: String(orgId),
          name: "Test",
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      )
    ).token;

  const call = (token: string, method: string, path: string, json?: unknown) =>
    setup.directory.auth.apiHandler[method as "GET"](
      new Request(`${BASE_URL}/api/core-platform/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(json === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(json === undefined || method === "GET" ? {} : { body: JSON.stringify(json) }),
      }),
    );

  it("answers 404 from every org route to a member without the action, with no-store caching", async () => {
    const { org, user, appA } = await world();
    const team = await make.team(org.id);
    const plain = await make.user();
    await make.orgMember(org.id, plain.id);
    const [invitation] = await database().query(
      `insert into core_platform.invitations (id, org_id, email, email_key, token_hash, expires_at)
       values (gen_random_uuid(), $1, 'x@example.com', 'x@example.com', repeat('d', 64), now() + interval '7 days') returning id`,
      [org.id],
    );
    const ids: Record<string, string> = {
      id: String(appA.id),
      userId: String(user.id),
      moduleId: "demo",
      orgId: String(org.id),
    };
    const token = await tokenFor(plain.id, org.id);
    const routes = directoryInternalsOf(setup.directory).routes;
    const checked: string[] = [];
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      if (IDENTITY.test(key) || OPEN_TO_MEMBERS.has(key)) continue;
      let path = route.path.replace(/:(\w+)/g, (_, name: string) => ids[name] ?? "x");
      if (route.path.startsWith("/org/teams/")) path = path.replace(String(appA.id), String(team.id));
      if (route.path.startsWith("/org/invitations/")) path = path.replace(String(appA.id), String(invitation?.id));
      const response = await call(token, route.method, path, route.method === "GET" ? undefined : {});
      expect(response.status, key).toBe(404);
      expect(response.headers.get("cache-control"), key).toBe("no-store");
      checked.push(key);
    }
    expect(checked.length).toBeGreaterThan(30);
    for (const key of OPEN_TO_MEMBERS) {
      const response = await call(token, key.split(" ")[0] ?? "GET", key.split(" ")[1] ?? "/");
      expect(response.status, key).toBe(200);
    }
  });

  it("refuses a cross-site request that carries a session cookie", async () => {
    const email = `cross-${Date.now()}@example.com`;
    const person = browser(setup.directory.auth);
    await person.post("/sign-up/email", { email, password: "correct horse battery staple", name: "Cross" });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    const evil = await person.request("/api/core-platform/v1/me/leave", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);
  });

  it("records each mutating route's audit action, with actor and org (SC-006)", async () => {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const token = await tokenFor(user.id, org.id);
    const ok = async (method: string, path: string, json?: unknown) => {
      const response = await call(token, method, path, json);
      expect(response.status, `${method} ${path}`).toBeLessThan(300);
      return response.status === 204 ? null : ((await response.json()) as Record<string, unknown>);
    };
    const invited = (await ok("POST", "/org/invitations", {
      emails: [`sweep-${Date.now()}@example.com`],
      roles: [],
    })) as {
      results: { invitationId: string }[];
    };
    const invitationId = String(invited.results[0]?.invitationId);
    await ok("POST", `/org/invitations/${invitationId}/resend`, {});
    await ok("DELETE", `/org/invitations/${invitationId}`);
    const team = (await ok("POST", "/org/teams", { name: "Sweep" })) as { id: string; base: string };
    const added = (await ok("POST", `/org/teams/${team.id}/members`, { userIds: [String(member.id)] })) as {
      base: string;
    };
    await ok("DELETE", `/org/teams/${team.id}/members/${member.id}`);
    const renamed = (await ok("PATCH", `/org/teams/${team.id}`, { name: "Sweep 2", base: added.base })) as {
      base: string;
    };
    await ok("DELETE", `/org/teams/${team.id}?base=${encodeURIComponent(renamed.base)}`);
    const app = (await ok("POST", "/apps", { name: "Sweep", slug: `sweep-${Date.now()}`, modules: ["demo"] })) as {
      id: string;
      base: string;
    };
    await ok("PUT", `/apps/${app.id}/modules/demo`, { enabled: false });
    await ok("PUT", `/apps/${app.id}/modules/demo`, { enabled: true });
    const settings = (await ok("GET", `/apps/${app.id}/modules/demo/settings`)) as { base: string; values: object };
    await ok("PUT", `/apps/${app.id}/modules/demo/settings`, {
      settings: { ...settings.values, maxProjects: 3 },
      base: settings.base,
    });
    const fresh = (await ok("GET", `/apps/${app.id}`)) as { base: string };
    const updated = (await ok("PATCH", `/apps/${app.id}`, { name: "Sweep 2", base: fresh.base })) as { base: string };
    await ok(
      "DELETE",
      `/apps/${app.id}?confirm=${encodeURIComponent("Sweep 2")}&base=${encodeURIComponent(updated.base)}`,
    );
    const orgSettings = (await ok("GET", "/org/settings")) as { base: string };
    await ok("PATCH", "/org/settings", { name: "Swept", base: orgSettings.base });
    await ok("POST", `/org/members/${member.id}/suspend`, { base: "active" });
    await ok("POST", `/org/members/${member.id}/reactivate`, { base: "suspended" });
    await ok("DELETE", `/org/members/${member.id}?base=active`);
    await ok("POST", `/me/apps/${appA.id}/used`, {});

    const actions = new Set(await auditActions(database, org.id));
    for (const action of [
      "platform:invitation:sent",
      "platform:invitation:resent",
      "platform:invitation:revoked",
      "platform:team:created",
      "platform:team:member-added",
      "platform:team:member-removed",
      "platform:team:updated",
      "platform:team:removed",
      "platform:app:created",
      "platform:app:module-disabled",
      "platform:app:module-enabled",
      "platform:app:module-settings-changed",
      "platform:app:updated",
      "platform:app:removed",
      "platform:org:updated",
      "platform:member:suspended",
      "platform:member:reactivated",
      "platform:member:removed",
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const rows = await database().query(
      "select actor_id, org_id from core_platform.audit_log where org_id = $1 and kind = 'admin_change' and actor_type = 'user'",
      [org.id],
    );
    expect(rows.every((row) => row.actor_id === user.id)).toBe(true);
    const [switched] = await database().query(
      "select 1 from core_platform.audit_log where org_id = $1 and action = 'platform:auth:app-switched'",
      [org.id],
    );
    expect(switched).toBeDefined();
  });
});
