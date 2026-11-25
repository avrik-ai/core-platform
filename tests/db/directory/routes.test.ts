/**
 * Every directory route (005 task T066; FR-027, FR-031, SC-006): a member without the action gets 404 from each, a
 * cross-site request with a session cookie is refused, responses aren't cached, and an audit sweep checks that the
 * mutating routes record their actions.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { switchOrg } from "../../../src/server/auth/orgs.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, builtInRole, createTestDirectory, inviteToken, type TestDirectory, worlds } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);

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

  /** Through apiCall, so every answer is checked against its route's description (feature 008, FR-025). */
  const call = (token: string, method: string, path: string, json?: unknown) =>
    apiCall(setup.directory.auth, method, path, { token, ...(json === undefined ? {} : { json }) });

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
      const { status, response } = await call(token, route.method, path, route.method === "GET" ? undefined : {});
      expect(status, key).toBe(404);
      expect(response.headers.get("cache-control"), key).toBe("no-store");
      checked.push(key);
    }
    expect(checked.length).toBeGreaterThan(30);
    for (const key of OPEN_TO_MEMBERS) {
      const { status } = await call(token, key.split(" ")[0] ?? "GET", key.split(" ")[1] ?? "/");
      expect(status, key).toBe(200);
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
      const { status, body } = await call(token, method, path, json);
      expect(status, `${method} ${path}`).toBeLessThan(300);
      return status === 204 ? null : (body as Record<string, unknown>);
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

  it("answers the session routes, lists and lookups as their descriptions say (feature 008, FR-025)", async () => {
    const open = createTestDirectory(database(), { orgs: { allowCreation: true } });
    const auth = open.directory.auth;
    const signedIn = async (email: string, name: string) => {
      const person = browser(auth);
      await person.post("/sign-up/email", { email, password: PASSWORD, name });
      await person.get(open.mail.lastTo(email)?.links[0] ?? "");
      const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
        email,
      ]);
      const as = (method: string, path: string, options: Parameters<typeof apiCall>[3] = {}) =>
        apiCall(auth, method, path, {
          ...options,
          headers: { cookie: person.headers().get("cookie") ?? "", origin: BASE_URL, ...options.headers },
        });
      return { id: String(user?.id), as };
    };
    const ok = async (
      call: Promise<{ status: number; body: unknown }>,
      status = 200,
    ): Promise<Record<string, unknown> & { items: Record<string, unknown>[] }> => {
      const result = await call;
      expect(result.status, JSON.stringify(result.body)).toBe(status);
      return result.body as never;
    };

    const stamp = Date.now();
    const owner = await signedIn(`routes-owner-${stamp}@example.com`, "Route Owner");
    const org = await make.org();
    await make.orgMember(org.id, owner.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: owner.id });
    const [session] = await database().query("select id from core_platform.sessions where user_id = $1", [owner.id]);
    await switchOrg(auth, String(session?.id), String(org.id));
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, owner.id);

    // The person's own settings.
    await ok(owner.as("GET", "/me/profile"));
    await ok(owner.as("PATCH", "/me/profile", { json: { name: "Route Owner 2", timezone: "UTC" } }));
    const pictured = await ok(
      owner.as("PUT", "/me/profile/picture", { body: png, headers: { "content-type": "image/png" } }),
    );
    const picture = new URL(String(pictured.picture));
    const image = await apiCall(
      auth,
      "GET",
      `${picture.pathname.replace("/api/core-platform/v1", "")}${picture.search}`,
    );
    expect(image.status).toBe(200);
    expect(image.response.headers.get("content-type")).toBe("image/png");
    expect(
      (await apiCall(auth, "GET", `${picture.pathname.replace("/api/core-platform/v1", "")}?exp=1&sig=x`)).status,
    ).toBe(404);
    expect((await ok(owner.as("DELETE", "/me/profile/picture"))).picture).toBeNull();
    await ok(owner.as("GET", "/me/preferences"));
    await ok(owner.as("PATCH", "/me/preferences", { json: { theme: "dark", defaultOrgId: String(org.id) } }));
    const created = await ok(
      owner.as("POST", "/me/tokens", {
        json: { name: "Script", expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
      }),
      201,
    );
    const tokenId = String((created.row as { id: string }).id);
    const rotated = await ok(owner.as("POST", `/me/tokens/${tokenId}/rotate`));
    expect((await ok(owner.as("GET", "/me/tokens"))).items.length).toBe(2);
    // With the person's session cookie as well, as a browser sends it: a revoked token is still refused.
    const bearer = (token: string) =>
      owner
        .as("GET", "/me/home", { headers: { authorization: `Bearer ${token}` } })
        .then((response) => response.status);
    expect(await bearer(String(created.token))).toBe(401);
    expect(await bearer(String(rotated.token))).toBe(200);
    await ok(owner.as("DELETE", `/me/tokens/${(rotated.row as { id: string }).id}`), 204);
    expect(await bearer(String(rotated.token))).toBe(401);
    expect((await owner.as("DELETE", `/me/tokens/${tokenId}`)).status).toBe(404);

    // Apps, the org, and switching.
    const app = await ok(
      owner.as("POST", "/apps", { json: { name: "Routes", slug: `routes-${stamp}`, modules: ["demo"] } }),
      201,
    );
    const appId = String(app.id);
    expect((await ok(owner.as("GET", "/apps?limit=1"))).items).toHaveLength(1);
    expect((await ok(owner.as("GET", `/apps/${appId}/members`))).items.length).toBeGreaterThan(0);
    expect((await ok(owner.as("GET", `/apps/${appId}/roles`))).items.length).toBeGreaterThan(0);
    expect((await ok(owner.as("GET", `/apps/${appId}/people?q=Route`))).items.length).toBeGreaterThan(0);
    await ok(owner.as("GET", `/apps/${appId}/modules`));
    await ok(owner.as("GET", "/org/modules"));
    await ok(owner.as("GET", `/apps/${appId}/modules/demo/settings`));
    const access = await ok(owner.as("GET", `/me/access?app=${appId}`));
    expect(access.effective).toBeDefined();
    expect((access.assignments as unknown[]).length).toBeGreaterThan(0);
    await ok(owner.as("GET", "/me/organization"));
    expect((await ok(owner.as("GET", "/me/orgs"))).items.some((item) => item.current)).toBe(true);
    await ok(owner.as("POST", `/me/apps/${appId}/used`), 204);
    expect((await ok(owner.as("GET", "/me/apps"))).items.some((item) => item.lastUsed)).toBe(true);
    expect((await ok(owner.as("GET", "/me/home"))).kind).toBe("app");
    let settings = await ok(owner.as("GET", "/org/settings"));
    settings = await ok(
      owner.as("PUT", `/org/settings/logo?base=${encodeURIComponent(String(settings.base))}`, {
        body: png,
        headers: { "content-type": "image/png" },
      }),
    );
    expect(settings.logo).toEqual(expect.any(String));
    await ok(owner.as("DELETE", `/org/settings/logo?base=${encodeURIComponent(String(settings.base))}`));
    const teams = await ok(owner.as("GET", "/org/teams"));
    await ok(owner.as("GET", `/org/teams/${teams.items[0]?.id}`));

    // Inviting, accepting and leaving.
    const inviteeEmail = `routes-invitee-${stamp}@example.com`;
    const invited = await ok(owner.as("POST", "/org/invitations", { json: { emails: [inviteeEmail] } }), 201);
    expect((invited.results as { outcome: string }[])[0]?.outcome).toBe("invited");
    const link = inviteToken(open.mail, inviteeEmail);
    expect((await ok(apiCall(auth, "GET", `/invitations/${encodeURIComponent(link)}`))).status).toBe("pending");
    expect((await ok(apiCall(auth, "GET", "/invitations/not-a-link"))).status).toBe("invalid");
    const members = await ok(owner.as("GET", "/org/members"));
    expect(members.items.map((item) => item.kind).sort()).toEqual(["invitation", "member"]);
    await ok(owner.as("GET", `/org/members/${owner.id}`));
    const invitee = await signedIn(inviteeEmail, "Invitee");
    const accepted = await ok(invitee.as("POST", `/invitations/${encodeURIComponent(link)}/accept`));
    expect(accepted.orgId).toBe(String(org.id));
    expect((await ok(invitee.as("GET", "/me/home"))).kind).toBe("no-access");
    await ok(invitee.as("POST", "/me/leave"), 204);

    // A new org, and its deletion.
    const made = await ok(
      owner.as("POST", "/orgs", { json: { name: "Routes Org", slug: `routes-org-${stamp}` } }),
      201,
    );
    const orgId = String(made.orgId);
    await ok(owner.as("POST", "/org/deletion", { json: { confirmName: "Routes Org" } }));
    expect((await ok(owner.as("GET", `/orgs/${orgId}/deletion`))).id).toBe(orgId);
    await ok(owner.as("DELETE", `/orgs/${orgId}/deletion`), 204);
  });
});
