/**
 * Feature 006's storage rules (task T006, data-model.md): connections, the Apps an account is available to, check
 * results, names, regions and the deprecated app_id backfill.
 */

import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const externalId = () =>
  `avrik-${newId()
    .replace(/[^a-z2-7]/g, "a")
    .slice(0, 26)}`;

describe("cloud account storage rules", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const query = (text: string, values: unknown[] = []) => database().query(text, values);

  const connection = (orgId: unknown, createdBy: unknown, row: Record<string, unknown> = {}) =>
    make.insert("cloud_connections", {
      id: newId(),
      org_id: orgId,
      provider: "aws",
      name: "Production",
      scope: "org",
      role_external_id: externalId(),
      expires_at: new Date(Date.now() + 7 * 86_400_000),
      created_by: createdBy,
      ...row,
    });

  it("keeps an account's Apps, connections and checks in its own org", async () => {
    const org = await make.org();
    const other = await make.org();
    const user = await make.user();
    const app = await make.app(org.id);
    const otherApp = await make.app(other.id);
    const account = await make.cloudAccount(org.id);
    expect(
      await outcome(make.insert("cloud_account_apps", { account_id: account.id, app_id: app.id, org_id: org.id })),
    ).toBe("ok");
    expect(
      await outcome(make.insert("cloud_account_apps", { account_id: account.id, app_id: otherApp.id, org_id: org.id })),
    ).toBe(PG.foreignKeyViolation);
    expect(
      await outcome(
        make.insert("cloud_account_apps", { account_id: account.id, app_id: otherApp.id, org_id: other.id }),
      ),
    ).toBe(PG.foreignKeyViolation);
    expect(await outcome(connection(other.id, user.id, { account_id: account.id }))).toBe(PG.foreignKeyViolation);
    expect(
      await outcome(
        make.insert("cloud_account_checks", {
          id: newId(),
          org_id: other.id,
          account_id: account.id,
          trigger: "test",
          outcome: "ok",
          duration_ms: 5,
        }),
      ),
    ).toBe(PG.foreignKeyViolation);
  });

  it("refuses a reused external ID, a malformed one, and a completed connection without its role", async () => {
    const org = await make.org();
    const user = await make.user();
    const first = await connection(org.id, user.id);
    expect(await outcome(connection(org.id, user.id, { role_external_id: first.role_external_id }))).toBe(
      PG.uniqueViolation,
    );
    expect(await outcome(connection(org.id, user.id, { role_external_id: "not-ours" }))).toBe(PG.checkViolation);
    expect(
      await outcome(
        query("update core_platform.cloud_connections set status = 'completed', completed_at = now() where id = $1", [
          first.id,
        ]),
      ),
    ).toBe(PG.checkViolation);
  });

  it("keeps names unique among accounts that aren't disconnected, ignoring case", async () => {
    const org = await make.org();
    const user = await make.user();
    const prod = await make.cloudAccount(org.id, { name: "Prod" });
    expect(await outcome(make.cloudAccount(org.id, { name: "prod" }))).toBe(PG.uniqueViolation);
    await query(
      "update core_platform.cloud_accounts set status = 'disconnected', disconnected_at = now(), disconnected_by = $2 where id = $1",
      [prod.id, user.id],
    );
    expect(await outcome(make.cloudAccount(org.id, { name: "PROD" }))).toBe("ok");
  });

  it("checks regions and the disconnected pair", async () => {
    const org = await make.org();
    expect(await outcome(make.cloudAccount(org.id, { default_region: "Europe" }))).toBe(PG.checkViolation);
    expect(
      await outcome(make.cloudAccount(org.id, { default_region: "us-east-1", allowed_regions: "{eu-west-1}" })),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        make.cloudAccount(org.id, { default_region: "eu-west-1", allowed_regions: "{eu-west-1,us-gov-west-1}" }),
      ),
    ).toBe("ok");
    const regions = Array.from({ length: 31 }, (_, index) => `eu-west-${index % 10}`);
    expect(await outcome(make.cloudAccount(org.id, { allowed_regions: `{${regions.join(",")}}` }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(make.cloudAccount(org.id, { disconnected_at: new Date() }))).toBe(PG.checkViolation);
    expect(
      await outcome(query("update core_platform.orgs set cloud_default_region = 'nowhere' where id = $1", [org.id])),
    ).toBe(PG.checkViolation);
  });

  it("bounds check results", async () => {
    const org = await make.org();
    const account = await make.cloudAccount(org.id);
    const check = (row: Record<string, unknown>) =>
      make.insert("cloud_account_checks", {
        id: newId(),
        org_id: org.id,
        account_id: account.id,
        trigger: "test",
        outcome: "ok",
        duration_ms: 5,
        ...row,
      });
    expect(await outcome(check({ outcome: "fine" }))).toBe(PG.checkViolation);
    expect(await outcome(check({ trigger: "cron" }))).toBe(PG.checkViolation);
    expect(await outcome(check({ duration_ms: -1 }))).toBe(PG.checkViolation);
    expect(await outcome(check({ reason: "x".repeat(501) }))).toBe(PG.checkViolation);
    expect(await outcome(check({ warnings: JSON.stringify({}) }))).toBe(PG.checkViolation);
    expect(
      await outcome(check({ warnings: JSON.stringify([{ module: null, kind: "unchecked", message: "x" }]) })),
    ).toBe("ok");
  });
});
