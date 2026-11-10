/**
 * Fail closed (004 task T023, FR-010, FR-032a, SC-009, constitution Principle III): engine errors, unavailable org
 * data, unknown actions and unwritable audit records all deny.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { auditFaults } from "../../../src/server/authz/audit.ts";
import { engineFaults } from "../../../src/server/authz/engine.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  decisionRecords,
  failEngine,
  failNextAuditInsert,
  failSnapshot,
  project,
  type TestAuthz,
  worlds,
} from "./helpers.ts";

describe("failures deny", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });
  afterEach(() => {
    engineFaults.failNext = 0;
    auditFaults.failNext = 0;
  });

  async function allowedWorld() {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:owner"), user: user.id });
    const access = asUser(setup.authz, user, org.id);
    expect(await access.check("demo:project:read", project("p1", appA.id))).toBe(true);
    return { org, access, resource: project("p1", appA.id) };
  }

  it("denies when the engine fails, and records why", async () => {
    const { org, access, resource } = await allowedWorld();
    failEngine();
    expect(await access.check("demo:project:read", resource)).toBe(false);
    const last = (await decisionRecords(database, org.id)).at(-1);
    expect(last?.decision).toBe("deny");
    expect(String(last?.details.error)).toContain("Injected engine failure");
  });

  it("denies when the org's data can't be loaded", async () => {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:owner"), user: user.id });
    failSnapshot(setup.authz);
    expect(await asUser(setup.authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(String((await decisionRecords(database, org.id)).at(-1)?.details.error)).toContain(
      "Injected snapshot failure",
    );
  });

  it("denies when the audit record can't be written (FR-032a)", async () => {
    const { org, access, resource } = await allowedWorld();
    const before = (await decisionRecords(database, org.id)).length;
    failNextAuditInsert();
    expect(await access.check("demo:project:read", resource)).toBe(false);
    expect((await decisionRecords(database, org.id)).length).toBe(before);
    failNextAuditInsert();
    expect(await access.filter("demo:project:read", [resource], (r) => r)).toEqual([]);
    failNextAuditInsert();
    expect((await access.capabilities(["demo:project:read"], resource)).allowed).toEqual({
      "demo:project:read": false,
    });
    // Once records can be written again, requests work again.
    expect(await access.check("demo:project:read", resource)).toBe(true);
  });

  it("throws for an unknown action in development, and denies it in production", async () => {
    const { access, resource } = await allowedWorld();
    await expect(access.check("demo:project:fly", resource)).rejects.toThrow(/Unknown action/);
    await expect(access.check("demo:project:read", { type: "demo::Spaceship", id: "x", appId: null })).rejects.toThrow(
      /Unknown resource type/,
    );
    const env = process.env as Record<string, string | undefined>;
    const previous = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      expect(await access.check("demo:project:fly", resource)).toBe(false);
    } finally {
      env.NODE_ENV = previous;
    }
  });
});
