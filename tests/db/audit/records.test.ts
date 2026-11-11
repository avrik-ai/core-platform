/**
 * Reading the audit log (008 task T029; US2 scenarios 1 to 4, 6 and 7; FR-014 to FR-017): what appears and in what
 * order, every filter alone and together, a record's detail with names and redaction, visibility, and unknown emails.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { getAuditRecord, listAuditRecords, REMOVED_RULE, UNKNOWN_EMAIL } from "../../../src/server/audit/records.ts";
import { demoRule, storeSet } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditWorlds, code, createTestAudit, DAY, HOUR, listPage, pastWeek, seed, type TestAudit } from "./helpers.ts";

describe("reading the audit log", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  it("shows the org's records newest first, paged by position, for the last 7 days by default", async () => {
    const { org, ownerAccess } = await worlds.org();
    const other = await worlds.org();
    const now = Date.now();
    const ids = await seed(
      database,
      Array.from({ length: 30 }, (_, index) => ({ org: org.id, at: new Date(now - (index + 2) * HOUR) })),
    );
    const [old] = await seed(database, [{ org: org.id, at: new Date(now - 8 * DAY) }]);
    const [installation] = await seed(database, [{ at: new Date(now - 3 * HOUR) }]);
    const [elsewhere] = await seed(database, [{ org: other.org.id, at: new Date(now - 3 * HOUR) }]);

    const first = await listAuditRecords(ownerAccess, { kind: "admin_change" }, { limit: 25 });
    expect(first.scope).toBe("org");
    // The org's own creation records from the factories are older than the window or absent; only seeded rows show.
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 25));
    expect(first.next).not.toBeNull();
    const second = await listAuditRecords(ownerAccess, { kind: "admin_change" }, { cursor: first.next, limit: 25 });
    expect(second.items.map((item) => item.id)).toEqual(ids.slice(25));
    expect(second.next).toBeNull();

    const all = [...first.items, ...second.items].map((item) => item.id);
    expect(all).not.toContain(old);
    expect(all).not.toContain(installation);
    expect(all).not.toContain(elsewhere);

    const wider = await listAuditRecords(
      ownerAccess,
      { kind: "admin_change", from: new Date(now - 9 * DAY).toISOString() },
      { limit: 100 },
    );
    expect(wider.items.map((item) => item.id)).toContain(old);
    expect(wider.items.map((item) => item.id)).not.toContain(installation);

    const summary = first.items[0];
    expect(summary).toMatchObject({
      kind: "admin_change",
      actor: { type: "system", id: null },
      action: "platform:test:changed",
      app: null,
      decision: null,
      source: "console",
      itemCount: 0,
    });
  });

  it("pages through records that share the same time without skipping any", async () => {
    const { org, ownerAccess } = await worlds.org();
    const at = new Date(Date.now() - 2 * HOUR);
    const ids = await seed(
      database,
      Array.from({ length: 5 }, () => ({ org: org.id, at })),
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listAuditRecords(ownerAccess, { kind: "admin_change" }, { cursor, limit: 2 });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.next;
    } while (cursor);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("filters by each field alone and together, matching list-page records through their items", async () => {
    const { org, owner, sales, marketing, member, ownerAccess } = await worlds.org();
    const alice = await member();
    const bob = await member();
    const [aliceDeny, aliceAllow, bobDeny, change, page, mixedPage, cli] = await seed(database, [
      {
        org: org.id,
        app: sales.id,
        actorId: alice.id,
        actorLabel: String(alice.email),
        action: "demo:project:read",
        resourceType: "demo::Project",
        resourceId: "p-1",
        decision: "deny",
      },
      {
        org: org.id,
        app: sales.id,
        actorId: alice.id,
        actorLabel: String(alice.email),
        action: "demo:project:read",
        resourceType: "demo::Project",
        resourceId: "p-2",
        decision: "allow",
      },
      {
        org: org.id,
        app: marketing.id,
        actorId: bob.id,
        actorLabel: String(bob.email),
        action: "demo:project:update",
        resourceType: "demo::Project",
        resourceId: "p-1",
        decision: "deny",
      },
      {
        org: org.id,
        actorId: owner.id,
        actorLabel: String(owner.email),
        kind: "admin_change",
        action: "platform:org:updated",
        resourceType: "platform::Org",
        resourceId: String(org.id),
      },
      listPage({
        org: org.id,
        app: sales.id,
        actorId: bob.id,
        items: [
          { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-1", allowed: true },
          { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-9", allowed: true },
        ],
      }),
      listPage({
        org: org.id,
        app: sales.id,
        actorId: alice.id,
        items: [
          { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-7", allowed: false },
          { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-8", allowed: true },
        ],
      }),
      { org: org.id, kind: "admin_change", source: "cli", action: "platform:app:module-enabled" },
    ]);
    const list = async (filters: Parameters<typeof listAuditRecords>[1]) =>
      (await listAuditRecords(ownerAccess, { ...pastWeek(), ...filters }, { limit: 100 })).items
        .map((item) => item.id)
        .sort();
    const sorted = (...values: (string | undefined)[]) => (values as string[]).sort();

    expect(await list({ kind: "authorization" })).toEqual(sorted(aliceDeny, aliceAllow, bobDeny, page, mixedPage));
    expect(await list({ actor: { type: "user", id: String(alice.id) } })).toEqual(
      sorted(aliceDeny, aliceAllow, mixedPage),
    );
    expect(await list({ actor: { type: "system" } })).toEqual(sorted(cli));
    expect(await list({ action: "demo:project:update" })).toEqual(sorted(bobDeny));
    expect(await list({ resourceType: "demo::Project", resourceId: "p-1" })).toEqual(sorted(aliceDeny, bobDeny, page));
    expect(await list({ resourceType: "platform::Org" })).toEqual(sorted(change));
    expect(await list({ decision: "deny" })).toEqual(sorted(aliceDeny, bobDeny, mixedPage));
    expect(await list({ decision: "allow" })).toEqual(sorted(aliceAllow, page, mixedPage));
    expect(await list({ appId: String(marketing.id) })).toEqual(sorted(bobDeny));
    expect(await list({ source: "cli" })).toEqual(sorted(cli));
    // Together: every filter must match, and a list page matches only through one item holding both.
    expect(
      await list({
        actor: { type: "user", id: String(alice.id) },
        decision: "deny",
        resourceType: "demo::Project",
        resourceId: "p-1",
        appId: String(sales.id),
      }),
    ).toEqual(sorted(aliceDeny));
    expect(await list({ resourceType: "demo::Project", resourceId: "p-8", decision: "deny" })).toEqual([]);
    expect(await list({ resourceType: "demo::Project", resourceId: "p-7", decision: "deny" })).toEqual(
      sorted(mixedPage),
    );
    expect(await list({ kind: "authorization", appId: String(sales.id), decision: "allow" })).toEqual(
      sorted(aliceAllow, page, mixedPage),
    );
    const pageSummary = (await listAuditRecords(ownerAccess, { ...pastWeek(), kind: "authorization" })).items.find(
      (item) => item.id === page,
    );
    expect(pageSummary?.itemCount).toBe(2);
    expect(pageSummary?.app).toEqual({ id: String(sales.id), name: "Sales" });
  });

  it("refuses filters it can't read", async () => {
    const { ownerAccess } = await worlds.org();
    expect(await code(listAuditRecords(ownerAccess, { from: "yesterday" }))).toBe("invalid");
    expect(
      await code(listAuditRecords(ownerAccess, { from: "2026-02-01T00:00:00Z", to: "2026-01-01T00:00:00Z" })),
    ).toBe("invalid");
    expect(await code(listAuditRecords(ownerAccess, { action: "x".repeat(201) }))).toBe("invalid");
    expect(await code(listAuditRecords(ownerAccess, {}, { cursor: "not-a-cursor" }))).toBe("invalid");
  });

  it("shows a decision's role, permission set and rule, and list-page items with rule names or removed", async () => {
    const { org, owner, ownerAccess } = await worlds.org();
    // A real decision, recorded by feature 004 with its reasons.
    expect(await ownerAccess.check("platform:audit:read", { type: "platform::Org" })).toBe(true);
    const { setId, policyIds } = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule()],
      name: "Project readers",
    });
    expect(setId).toBeTruthy();
    const removedPolicy = newId();
    const [page] = await seed(database, [
      listPage({
        org: org.id,
        actorId: owner.id,
        items: [
          {
            action: "demo:project:read",
            resourceType: "demo::Project",
            resourceId: "p-1",
            allowed: true,
            policies: [policyIds[0] as string],
          },
          {
            action: "demo:project:read",
            resourceType: "demo::Project",
            resourceId: "p-2",
            allowed: true,
            policies: [removedPolicy],
          },
          { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-3", allowed: false },
        ],
      }),
    ]);
    const decisions = await listAuditRecords(ownerAccess, {
      kind: "authorization",
      action: "platform:audit:read",
      resourceType: "platform::Org",
    });
    const decision = decisions.items.at(-1);
    expect(decision).toBeDefined();
    const detail = await getAuditRecord(ownerAccess, String(decision?.id));
    expect(detail.decision).toBe("allow");
    expect(detail.actionLabel).toBe("View the audit log");
    expect(detail.reasons.length).toBeGreaterThan(0);
    expect(detail.reasons[0]).toMatchObject({ role: "Org Owner", effect: "allow" });
    expect(detail.reasons[0]?.permissionSet).toBeTruthy();
    expect(detail.reasons[0]?.rule).toBeTruthy();
    expect(JSON.stringify(detail)).not.toMatch(/permit\s*\(|forbid\s*\(/);

    const listed = await getAuditRecord(ownerAccess, String(page));
    expect(listed.itemCount).toBe(3);
    expect(listed.items).toEqual([
      expect.objectContaining({
        resourceId: "p-1",
        allowed: true,
        rules: [expect.stringMatching(/^Project readers: /)],
      }),
      expect.objectContaining({ resourceId: "p-2", allowed: true, rules: [REMOVED_RULE] }),
      expect.objectContaining({ resourceId: "p-3", allowed: false, rules: [] }),
    ]);
    expect(listed.details).not.toHaveProperty("items");
    expect(JSON.stringify(listed)).not.toMatch(/permit\s*\(/);
  });

  it("redacts secrets from admin changes and shows removed people as recorded", async () => {
    const { org, ownerAccess, member } = await worlds.org();
    const gone = await member();
    const [change] = await seed(database, [
      {
        org: org.id,
        kind: "admin_change",
        actorId: gone.id,
        actorLabel: "former@example.com",
        action: "platform:sso:updated",
        details: {
          before: { clientSecret: "s3cr3t", issuer: "https://idp.example", nested: { token: "tok", tokenId: "t-1" } },
          after: { secret: "x", apiKey: "acp_live", keyId: "k-1", password_hash: "h", issuer: "https://idp2.example" },
        },
      },
    ]);
    await database().query("update core_platform.users set removed_at = now(), email = $2 where id = $1", [
      gone.id,
      `removed-${newId()}@example.invalid`,
    ]);
    const detail = await getAuditRecord(ownerAccess, String(change));
    expect(detail.actor).toEqual({ type: "user", id: String(gone.id), label: "former@example.com" });
    expect(detail.details).toEqual({
      before: { issuer: "https://idp.example", nested: { tokenId: "t-1" } },
      after: { keyId: "k-1", issuer: "https://idp2.example" },
    });
    expect(JSON.stringify(detail)).not.toMatch(/s3cr3t|acp_live|"tok"/);
  });

  it("answers not found to a member without audit access, and for another org's record", async () => {
    const { org, member, as, ownerAccess } = await worlds.org();
    const other = await worlds.org();
    const [mine] = await seed(database, [{ org: org.id }]);
    const [theirs] = await seed(database, [{ org: other.org.id }]);
    const plain = await member();
    expect(await code(listAuditRecords(as(plain)))).toBe("not-found");
    expect(await code(getAuditRecord(as(plain), String(mine)))).toBe("not-found");
    expect(await code(getAuditRecord(ownerAccess, String(theirs)))).toBe("not-found");
    expect(await code(getAuditRecord(ownerAccess, "not-an-id"))).toBe("not-found");
    expect(await code(getAuditRecord(ownerAccess, newId()))).toBe("not-found");
    const auditor = await member([{ role: "platform:auditor" }]);
    expect((await getAuditRecord(as(auditor), String(mine))).id).toBe(mine);
  });

  it('shows a failed sign-in for an unknown email as "Unknown email", with no address or HMAC', async () => {
    const { org, ownerAccess } = await worlds.org();
    const hmac = "a".repeat(64);
    const [failed] = await seed(database, [
      {
        org: org.id,
        kind: "authentication",
        actorType: "system",
        action: "platform:auth:sign-in-failed",
        details: { reason: "INVALID_EMAIL_OR_PASSWORD", emailKey: hmac },
      },
    ]);
    const page = await listAuditRecords(ownerAccess, { ...pastWeek(), kind: "authentication" });
    const summary = page.items.find((item) => item.id === failed);
    expect(summary?.actor).toEqual({ type: "system", id: null, label: UNKNOWN_EMAIL });
    expect(JSON.stringify(summary)).not.toContain(hmac);
    const detail = await getAuditRecord(ownerAccess, String(failed));
    expect(detail.actor.label).toBe(UNKNOWN_EMAIL);
    expect(JSON.stringify(detail)).not.toContain(hmac);
    expect(detail.details).toEqual({ reason: "INVALID_EMAIL_OR_PASSWORD" });
  });
});
