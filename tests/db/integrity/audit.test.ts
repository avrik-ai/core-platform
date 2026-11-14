/** US4: audit records are append-only and keep their meaning (FR-014 to FR-016). */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("audit records", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("can't be updated, deleted or truncated, by any connection (FR-014)", async () => {
    const record = await make.audit();
    expect(
      await outcome(database().query("update core_platform.audit_log set action = 'x' where id = $1", [record.id])),
    ).toBe(PG.restrictViolation);
    expect(await outcome(database().query("delete from core_platform.audit_log where id = $1", [record.id]))).toBe(
      PG.restrictViolation,
    );
    expect(await outcome(database().query("truncate core_platform.audit_log"))).toBe(PG.restrictViolation);
    expect(await database().query("select id from core_platform.audit_log where id = $1", [record.id])).toHaveLength(1);
  });

  it("need an org when they name an App", async () => {
    expect(await outcome(make.audit({ app_id: newId() }))).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ org_id: newId(), app_id: newId() }))).toBe("ok");
  });

  it("have a decision exactly when they record an authorization", async () => {
    const actor = { actor_type: "user", actor_id: newId() };
    expect(await outcome(make.audit({ ...actor, kind: "authorization" }))).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ ...actor, kind: "authorization", decision: "deny" }))).toBe("ok");
    expect(await outcome(make.audit({ kind: "admin_change", decision: "allow" }))).toBe(PG.checkViolation);
  });

  it("have a module exactly when they're module events (feature 011)", async () => {
    const org = { org_id: newId() };
    expect(await outcome(make.audit({ ...org, kind: "module_event", module: "notes" }))).toBe("ok");
    expect(await outcome(make.audit({ ...org, kind: "module_event" }))).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ ...org, kind: "admin_change", module: "notes" }))).toBe(PG.checkViolation);
    expect(
      await outcome(
        make.audit({ ...org, kind: "authorization", decision: "allow", actor_type: "system", module: "notes" }),
      ),
    ).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ ...org, kind: "module_event", module: "notes", decision: "allow" }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(make.audit({ ...org, kind: "module_event", module: "Notes" }))).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ ...org, kind: "module_event", module: `m${"x".repeat(63)}` }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(make.audit({ ...org, kind: "admin_change" }))).toBe("ok");
  });

  it("keep module events append-only (feature 011, US4)", async () => {
    const record = await make.audit({ org_id: newId(), kind: "module_event", module: "notes" });
    expect(
      await outcome(database().query("update core_platform.audit_log set details = '{}' where id = $1", [record.id])),
    ).toBe(PG.restrictViolation);
    expect(await outcome(database().query("delete from core_platform.audit_log where id = $1", [record.id]))).toBe(
      PG.restrictViolation,
    );
  });

  it("name the actor unless the system acted", async () => {
    expect(await outcome(make.audit({ actor_type: "user" }))).toBe(PG.checkViolation);
    expect(await outcome(make.audit({ actor_type: "service_account", actor_id: newId() }))).toBe("ok");
    expect(await outcome(make.audit({ actor_type: "system" }))).toBe("ok");
  });

  it("keep their values after the org and user they mention are removed (FR-016)", async () => {
    const { org, user } = await make.member();
    const record = await make.audit({
      org_id: org.id,
      kind: "authorization",
      decision: "allow",
      actor_type: "user",
      actor_id: user.id,
      actor_label: user.email,
      determining_policies: ["policy-1"],
    });
    await database().query("update core_platform.users set removed_at = now() where id = $1", [user.id]);
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [org.id]);

    const [after] = await database().query("select * from core_platform.audit_log where id = $1", [record.id]);
    expect(after).toEqual(record);
  });

  it("without an org are installation-level and never appear in an org's records (FR-015a)", async () => {
    const org = await make.org();
    const installation = await make.audit({ action: "platform:license:install" });
    await make.audit({ org_id: org.id, action: "platform:org:update" });

    const forOrg = await database().query("select id from core_platform.audit_log where org_id = $1", [org.id]);
    expect(forOrg.map((row) => row.id)).not.toContain(installation.id);
    const forInstallation = await database().query("select id from core_platform.audit_log where org_id is null");
    expect(forInstallation.map((row) => row.id)).toContain(installation.id);
  });
});
