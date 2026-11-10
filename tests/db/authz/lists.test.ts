/**
 * Lists and capability maps (004 task T024, FR-015, FR-016): SQL scoping by App, one batch check per page, pages that
 * never reveal hidden items, and booleans only for the browser.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { paginateAuthorized } from "../../../src/server/authz/access.ts";
import type { ResourceRef } from "../../../src/server/authz/declarations.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  decisionRecords,
  demoRule,
  project,
  storeSet,
  type TestAuthz,
  worlds,
} from "./helpers.ts";

describe("lists and capabilities", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  it("filters a page in order with one audit record holding every item", async () => {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id, app: appA.id });
    const items = [project("1", appA.id), project("2", appB.id), project("3", appA.id)];
    const access = asUser(setup.authz, user, org.id);
    const before = (await decisionRecords(database, org.id)).length;
    expect(
      (await access.filter("demo:project:read", items, (item) => item)).map((item) => (item as { id: string }).id),
    ).toEqual(["1", "3"]);
    const records = await decisionRecords(database, org.id);
    expect(records.length).toBe(before + 1);
    const batch = records.at(-1);
    expect(batch?.decision).toBe("deny");
    expect(batch?.resource_id).toBeNull();
    expect((batch?.details.items as unknown[] | undefined)?.length).toBe(3);
  });

  it("scopes lists in SQL by the Apps where a held role could allow the action", async () => {
    const { org, user, appA, appB } = await world();
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, user.id);
    const access = asUser(setup.authz, user, org.id);
    expect(await access.appsAllowing("demo:project:read")).toEqual([]);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), team: team.id, app: appB.id });
    expect(await access.appsAllowing("demo:project:read")).toEqual([String(appB.id)]);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await access.appsAllowing("demo:project:read")).toBe("all");
    expect(
      await asUser(setup.authz, user, org.id, { appId: String(appA.id) }).appsAllowing("demo:project:read"),
    ).toEqual([String(appA.id)]);
  });

  it("fills pages without revealing how many items were hidden", async () => {
    const { org, user, appA } = await world();
    const allowed = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }] })],
    });
    await assign({ org: org.id, role: allowed.roleId as string, user: user.id });
    // 50 projects, of which every second one up to 40 is visible: 20 in all.
    const all = Array.from({ length: 50 }, (_, i) =>
      project(`p${i}`, appA.id, { environment: i % 2 === 0 && i < 40 ? "sandbox" : "production" }),
    );
    const fetch = async (cursor: string | null, limit: number) => {
      const start = cursor ? Number(cursor) : 0;
      const items = all.slice(start, start + limit);
      return { items, next: start + limit < all.length ? String(start + limit) : null };
    };
    const access = asUser(setup.authz, user, org.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    const pages: number[] = [];
    do {
      const page: { items: ResourceRef[]; next: string | null } = await paginateAuthorized({
        access,
        action: "demo:project:read",
        pageSize: 8,
        fetch,
        toResource: (item) => item,
        cursor,
      });
      seen.push(...page.items.map((item) => (item as { id: string }).id));
      pages.push(page.items.length);
      expect(Object.keys(page).sort()).toEqual(["items", "next"]);
      cursor = page.next;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => `p${i * 2}`));
    expect(pages.slice(0, 2)).toEqual([8, 8]);
  });

  it("returns booleans for the browser, with one batch record", async () => {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:editor"), user: user.id });
    const before = (await decisionRecords(database, org.id)).length;
    const capabilities = await asUser(setup.authz, user, org.id).capabilities(
      ["demo:project:read", "demo:project:update", "demo:project:delete"],
      project("p1", appA.id),
    );
    expect(capabilities.allowed).toEqual({
      "demo:project:read": true,
      "demo:project:update": true,
      "demo:project:delete": false,
    });
    expect(JSON.stringify(capabilities)).not.toMatch(/permit|forbid/);
    const records = await decisionRecords(database, org.id);
    expect(records.length).toBe(before + 1);
    expect(records.at(-1)?.action).toBe("batch");
  });
});
