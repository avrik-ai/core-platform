/** The licensing tables and columns (feature 009 task T013, data-model.md). */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { readFileSync } from "node:fs";

const license = (orgId: unknown, row: Record<string, unknown> = {}) => ({
  id: newId(),
  org_id: orgId,
  key: "a.b.c",
  license_id: "lic_1",
  customer: "Example Corp",
  edition: "pro",
  starts_at: new Date("2026-01-01"),
  ends_at: new Date("2027-01-01"),
  claims: {},
  ...row,
});

describe("licensing schema", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const q = (text: string, values?: unknown[]) => database().query(text, values);
  const fails = async (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ code });
  const version = async (key: string) =>
    Number((await q("select version from core_platform.authz_versions where key = $1", [key]))[0]?.version ?? 0);

  describe("installation", () => {
    it("has exactly one row after migrating, which can't be added to, changed or deleted", async () => {
      const rows = await q("select id from core_platform.installation");
      expect(rows).toHaveLength(1);
      await fails(q("insert into core_platform.installation default values"), PG.uniqueViolation);
      await fails(q("insert into core_platform.installation (singleton) values (false)"), PG.checkViolation);
      await fails(q("update core_platform.installation set created_at = now()"), PG.restrictViolation);
      await fails(q("delete from core_platform.installation"), PG.restrictViolation);
    });
  });

  describe("licenses", () => {
    it("allows one key per org and one installation key", async () => {
      const org = await make.org();
      await make.insert("licenses", license(org.id));
      await fails(make.insert("licenses", license(org.id)), PG.uniqueViolation);
      await make.insert("licenses", license(null));
      await fails(make.insert("licenses", license(null)), PG.uniqueViolation);
      await q("delete from core_platform.licenses where org_id is null");
    });

    it("checks the edition and customer", async () => {
      const org = await make.org();
      await fails(make.insert("licenses", license(org.id, { edition: "oss" })), PG.checkViolation);
      await fails(make.insert("licenses", license(org.id, { customer: "" })), PG.checkViolation);
      await fails(make.insert("licenses", license(org.id, { customer: "x".repeat(201) })), PG.checkViolation);
    });

    it("bumps the org's version, and the installation key bumps the built-ins", async () => {
      const org = await make.org();
      const before = await version(`org:${org.id}`);
      await make.insert("licenses", license(org.id));
      expect(await version(`org:${org.id}`)).toBeGreaterThan(before);
      const builtins = await version("builtins");
      await make.insert("licenses", license(null));
      expect(await version("builtins")).toBeGreaterThan(builtins);
      await q("delete from core_platform.licenses where org_id is null");
    });
  });

  describe("module_seats", () => {
    it("keys seats by org, module and user, needs a membership, and goes with it", async () => {
      const { org, user } = await make.member();
      const seat = { org_id: org.id, module_id: "reports", user_id: user.id };
      await make.insert("module_seats", seat);
      await fails(make.insert("module_seats", seat), PG.uniqueViolation);
      const stranger = await make.user();
      await fails(make.insert("module_seats", { ...seat, user_id: stranger.id }), PG.foreignKeyViolation);
      const before = await version(`org:${org.id}`);
      await q("delete from core_platform.org_members where org_id = $1 and user_id = $2", [org.id, user.id]);
      expect(await q("select * from core_platform.module_seats where org_id = $1", [org.id])).toEqual([]);
      expect(await version(`org:${org.id}`)).toBeGreaterThan(before);
    });
  });

  describe("license_notices", () => {
    it("checks the kind, and claims each notice once", async () => {
      const org = await make.org();
      const notice = {
        id: newId(),
        org_id: org.id,
        module_id: "reports",
        kind: "expiring-30",
        ends_at: new Date("2027-01-01"),
      };
      await make.insert("license_notices", notice);
      await fails(make.insert("license_notices", { ...notice, id: newId() }), PG.uniqueViolation);
      await fails(make.insert("license_notices", { ...notice, id: newId(), kind: "expiring-2" }), PG.checkViolation);
      await make.insert("license_notices", { ...notice, id: newId(), ends_at: new Date("2028-01-01") });
    });
  });

  describe("entitlements", () => {
    it("checks the lengths", async () => {
      const org = await make.org();
      await make.entitlement(org.id, { grace_days: 0, read_only_days: 365 });
      await fails(make.entitlement(org.id, { grace_days: 366 }), PG.checkViolation);
      await fails(make.entitlement(org.id, { read_only_days: -1 }), PG.checkViolation);
    });

    it("allows only seats and apps, each a positive integer", async () => {
      const org = await make.org();
      await make.entitlement(org.id, { limits: { seats: 5, apps: 1 } });
      await make.entitlement(org.id, { limits: {} });
      for (const limits of [{ users: 5 }, { seats: 0 }, { apps: 1.5 }, { seats: "5" }, { seats: null }]) {
        await fails(make.entitlement(org.id, { limits }), PG.checkViolation);
      }
    });
  });

  describe("apps.modules_enabled_at", () => {
    it("is backfilled from the App's created_at for modules already on", async () => {
      const sql = readFileSync(new URL("../../../src/db/migrations/0018_licensing.sql", import.meta.url), "utf8");
      const backfill = sql
        .split("--> statement-breakpoint")
        .find((statement) => statement.includes('UPDATE "core_platform"."apps" SET "modules_enabled_at"'));
      expect(backfill).toBeDefined();
      const org = await make.org();
      const app = await make.app(org.id, {
        enabled_modules: ["demo", "reports"],
        created_at: new Date("2024-03-01T10:00:00.000Z"),
      });
      // As before the migration: nothing stamped.
      await q("update core_platform.apps set modules_enabled_at = '{}' where id = $1", [app.id]);
      await q((backfill as string).replace(/^--.*$/gm, ""));
      const [row] = await q("select modules_enabled_at from core_platform.apps where id = $1", [app.id]);
      expect(row?.modules_enabled_at).toEqual({
        demo: "2024-03-01T10:00:00.000Z",
        reports: "2024-03-01T10:00:00.000Z",
      });
    });

    it("stamps modules as they're turned on and drops them when they're turned off", async () => {
      const org = await make.org();
      const app = await make.app(org.id, { enabled_modules: ["demo"] });
      expect(Object.keys(app.modules_enabled_at as object)).toEqual(["demo"]);
      const demoAt = (app.modules_enabled_at as Record<string, string>).demo;
      const [changed] = await q(
        "update core_platform.apps set enabled_modules = $2 where id = $1 returning modules_enabled_at",
        [app.id, JSON.stringify(["demo", "reports"])],
      );
      const stamped = changed?.modules_enabled_at as Record<string, string>;
      expect(stamped.demo).toBe(demoAt);
      expect(Date.parse(stamped.reports as string)).toBeGreaterThan(0);
      const [off] = await q(
        "update core_platform.apps set enabled_modules = '[\"reports\"]' where id = $1 returning modules_enabled_at",
        [app.id],
      );
      expect(Object.keys(off?.modules_enabled_at as object)).toEqual(["reports"]);
    });
  });
});
