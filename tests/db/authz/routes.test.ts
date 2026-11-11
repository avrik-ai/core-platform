/**
 * The /authz routes (contracts/http.md; feature 008, task T045): every route an admin uses, through apiCall(), which
 * checks each answer against the route's description. An Org Owner calls them with a personal token.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, demoRule, project, type TestAuthz, worlds } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

// biome-ignore lint/suspicious/noExplicitAny: apiCall() has checked each body against its route's schema.
type Body = Record<string, any>;

describe("authorization routes", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  async function owner() {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const { token } = await createPersonalToken(
      { db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL },
      {
        userId: String(user.id),
        orgId: String(org.id),
        name: `Test ${newId().slice(-6)}`,
        expiresAt: new Date(Date.now() + DAY),
        viaSsoSession: false,
      },
    );
    const call = async (method: string, path: string, json?: unknown) => {
      const called = await apiCall(setup.auth, method, `/authz${path}`, {
        token,
        ...(json === undefined ? {} : { json }),
      });
      return { status: called.status, body: called.body as Body };
    };
    return { org, user, appA, appB, call };
  }

  it("reads the definition, capabilities and the pickers' directory", async () => {
    const { appA, user, call } = await owner();
    const definition = await call("GET", "/definition");
    expect(definition.status).toBe(200);
    expect(definition.body.modules.map((module: Body) => module.id)).toContain("demo");

    const capabilities = await call(
      "GET",
      `/capabilities?actions=platform:app:read,platform:role:read,unknown:thing:read&app=${appA.id}`,
    );
    expect(capabilities.status).toBe(200);
    expect(capabilities.body.allowed).toEqual({
      "platform:app:read": true,
      "platform:role:read": false,
      "unknown:thing:read": false,
    });

    expect((await call("GET", "/capabilities?actions=platform:role:read")).body.allowed).toEqual({
      "platform:role:read": true,
    });

    const directory = await call("GET", `/directory?q=${encodeURIComponent(String(user.email))}`);
    expect(directory.status).toBe(200);
    expect(directory.body.principals).toEqual([expect.objectContaining({ type: "user", id: String(user.id) })]);
    expect(directory.body.apps).toHaveLength(2);
  });

  it("creates, changes, copies and removes roles and permission sets", async () => {
    const { call } = await owner();
    const builtIns = await call("GET", "/roles");
    expect(builtIns.status).toBe(200);
    expect(builtIns.body.next).toBeNull();
    expect((await call("GET", "/roles?module=demo")).body.items.every((role: Body) => role.moduleId === "demo")).toBe(
      true,
    );
    expect((await call("GET", "/permission-sets?kind=guardrail")).status).toBe(200);

    const draft = { kind: "role", name: "Project readers", rules: [demoRule()] };
    const preview = await call("POST", "/permission-sets/preview", draft);
    expect(preview.status).toBe(200);
    expect(preview.body.problems).toEqual([]);

    const saved = await call("PUT", "/permission-sets", { ...draft, baseVersion: null });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ name: "Project readers", currentVersion: 1, builtIn: false });
    const setId = saved.body.id as string;
    const second = await call("PUT", "/permission-sets", {
      ...draft,
      id: setId,
      rules: [demoRule({ actions: ["demo:project:read", "demo:project:update"] })],
      baseVersion: 1,
    });
    expect(second.body.currentVersion).toBe(2);
    expect((await call("PUT", "/permission-sets", { ...draft, id: setId, baseVersion: 1 })).status).toBe(409);
    expect((await call("GET", `/permission-sets/${setId}?version=1`)).body.version.version).toBe(1);
    const rolledBack = await call("POST", `/permission-sets/${setId}/rollback`, { toVersion: 1, baseVersion: 2 });
    expect(rolledBack.status).toBe(200);
    expect(rolledBack.body.version.rolledBackFrom).toBe(1);
    expect((await call("GET", "/permission-sets")).body.items.map((set: Body) => set.id)).toContain(setId);

    const created = await call("POST", "/roles", { name: "Readers", scope: "app", permissionSetIds: [setId] });
    expect(created.status).toBe(201);
    const roleId = created.body.id as string;
    expect((await call("POST", "/roles", { name: "Readers", scope: "app", permissionSetIds: [setId] })).status).toBe(
      409,
    );
    expect((await call("POST", "/roles", { name: "", scope: "app", permissionSetIds: [setId] })).status).toBe(422);
    expect((await call("GET", `/roles/${roleId}`)).body.permissionSets).toEqual([
      { id: setId, name: "Project readers" },
    ]);
    const updated = await call("PATCH", `/roles/${roleId}`, { description: "Read projects." });
    expect(updated.body.description).toBe("Read projects.");
    const copy = await call("POST", `/roles/${roleId}/copy`, { name: "Readers copy" });
    expect(copy.status).toBe(201);

    expect((await call("DELETE", `/roles/${copy.body.id}?confirm=0`)).status).toBe(204);
    expect((await call("DELETE", `/roles/${roleId}?confirm=0`)).status).toBe(204);
    expect((await call("DELETE", `/permission-sets/${setId}`)).status).toBe(204);
    expect((await call("GET", `/roles/${roleId}`)).status).toBe(404);
    expect((await call("GET", `/permission-sets/${newId()}`)).status).toBe(404);
  });

  it("assigns and unassigns roles, and explains a principal's access", async () => {
    const { org, appA, call } = await owner();
    const person = await make.user();
    await make.orgMember(org.id, person.id);
    const assigned = await call("POST", "/assignments", {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "user", id: String(person.id) },
      appId: String(appA.id),
    });
    expect(assigned.status).toBe(201);
    expect(assigned.body.app).toEqual({ id: String(appA.id), name: "Sales" });

    const listed = await call("GET", `/assignments?principalType=user&principalId=${person.id}&limit=10`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: Body) => item.id)).toEqual([assigned.body.id]);
    expect(listed.body.next).toBeNull();

    const simulated = await call("POST", "/simulate", {
      principal: { type: "user", id: String(person.id) },
      action: "demo:project:read",
      resource: project("p1", appA.id),
    });
    expect(simulated.status).toBe(200);
    expect(simulated.body.decision).toBe("allow");

    const effective = await call(
      "GET",
      `/effective?principalType=user&principalId=${person.id}&app=${appA.id}&module=demo`,
    );
    expect(effective.status).toBe(200);
    expect(effective.body.modules.map((module: Body) => module.id)).toEqual(["demo"]);
    expect((await call("GET", "/effective?principalType=robot&principalId=x")).status).toBe(422);

    expect((await call("DELETE", `/assignments/${assigned.body.id}`)).status).toBe(204);
    expect((await call("GET", `/assignments?principalType=user&principalId=${person.id}`)).body.items).toEqual([]);
  });

  it("is unauthenticated without a credential", async () => {
    const { status } = await apiCall(setup.auth, "GET", "/authz/roles");
    expect(status).toBe(401);
  });
});
