/**
 * The audit routes (008 task T032; contracts/http.md): every route through apiCall(), which checks each answer against
 * its description, for an org reader, an App Admin, a service account, a member without access, no credential, and an
 * Org Owner's session while the org is scheduled for deletion. The export's CSV type and disposition.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { BOM } from "../../../src/server/audit/csv.ts";
import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  auditWorlds,
  builtInRole,
  createTestAudit,
  DAY,
  listPage,
  parseCsv,
  pastWeek,
  readAll,
  seed,
  type TestAudit,
  tokenFor,
} from "./helpers.ts";

describe("audit routes", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  const auth = () => setup.directory.auth;
  const query = (values: Record<string, string>) => `?${new URLSearchParams(values).toString()}`;

  async function orgWithRecords() {
    const world = await worlds.org();
    const [inSales, orgWide] = await seed(database, [
      {
        org: world.org.id,
        app: world.sales.id,
        decision: "deny",
        action: "demo:project:read",
        resourceType: "demo::Project",
        resourceId: "p-1",
      },
      {
        org: world.org.id,
        kind: "admin_change",
        action: "platform:org:updated",
        actorLabel: "=1+1",
        actorType: "user",
        actorId: world.owner.id,
      },
      listPage({
        org: world.org.id,
        app: world.sales.id,
        items: [{ action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-2", allowed: true }],
      }),
    ]);
    return { ...world, inSales: String(inSales), orgWide: String(orgWide) };
  }

  it("serves an org reader every route, with the CSV's type and disposition", async () => {
    const { org, owner, inSales, orgWide } = await orgWithRecords();
    const token = await tokenFor(setup, owner.id, org.id);
    const window = query(pastWeek());

    const list = await apiCall(auth(), "GET", `/audit${window}&limit=2`, { token });
    expect(list.status).toBe(200);
    const page = list.body as { items: { id: string }[]; next: string | null; scope: unknown };
    expect(page.scope).toBe("org");
    expect(page.items).toHaveLength(2);
    expect(page.next).not.toBeNull();
    const rest = await apiCall(auth(), "GET", `/audit${window}&limit=2&cursor=${page.next}`, { token });
    expect((rest.body as { items: unknown[]; next: null }).items).toHaveLength(1);
    expect((rest.body as { next: null }).next).toBeNull();

    const detail = await apiCall(auth(), "GET", `/audit/${inSales}`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: inSales, decision: "deny", app: { name: "Sales" } });

    const exported = await apiCall(auth(), "GET", `/audit/export${window}`, { token });
    expect(exported.status).toBe(200);
    expect(exported.response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(exported.response.headers.get("content-disposition")).toMatch(
      new RegExp(`^attachment; filename="audit-${org.slug}-\\d{4}-\\d\\d-\\d\\d\\.csv"$`),
    );
    expect(exported.response.headers.get("cache-control")).toBe("no-store");
    expect(exported.response.headers.get("x-record-count")).toBe("3");
    const text = await readAll(exported.response.body as ReadableStream<Uint8Array>);
    expect(text.startsWith(BOM)).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows).toHaveLength(4);
    expect(exported.text).toContain(`"'=1+1"`);

    const retention = await apiCall(auth(), "GET", "/audit/retention", { token });
    expect(retention.status).toBe(200);
    expect(retention.body).toEqual({ days: null, nextRunAfter: null });

    const filtered = await apiCall(auth(), "GET", `/audit${query({ ...pastWeek(), kind: "admin_change" })}`, { token });
    expect((filtered.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([orgWide]);
  });

  it("limits an App Admin to their Apps, and answers not found for another App", async () => {
    const { org, sales, marketing, member } = await orgWithRecords();
    const admin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const token = await tokenFor(setup, admin.id, org.id);
    const list = await apiCall(auth(), "GET", `/audit${query(pastWeek())}`, { token });
    expect(list.status).toBe(200);
    expect((list.body as { scope: unknown }).scope).toEqual({ apps: [String(sales.id)] });
    expect((list.body as { items: unknown[] }).items).toHaveLength(2);
    const other = await apiCall(auth(), "GET", `/audit${query({ ...pastWeek(), app: String(marketing.id) })}`, {
      token,
    });
    expect(other.status).toBe(404);
    expect(other.body).toMatchObject({ error: "not_found", message: expect.any(String) });
    const otherExport = await apiCall(auth(), "GET", `/audit/export${query({ app: String(marketing.id) })}`, { token });
    expect(otherExport.status).toBe(404);
    const retention = await apiCall(auth(), "GET", "/audit/retention", { token });
    expect(retention.status).toBe(200);
  });

  it("serves a service account holding Auditor with its key", async () => {
    const { org, inSales } = await orgWithRecords();
    const { make, assign } = worlds;
    const account = await make.serviceAccount(org.id);
    await assign({ org: org.id, role: builtInRole("platform:auditor"), serviceAccount: account.id });
    const { key } = await createServiceAccountKey(
      { db: internalsOf(auth()).environment.db, baseURL: BASE_URL },
      { serviceAccountId: String(account.id), name: "Reader", expiresAt: new Date(Date.now() + 30 * DAY) },
    );
    const detail = await apiCall(auth(), "GET", `/audit/${inSales}`, { token: key });
    expect(detail.status).toBe(200);
    const list = await apiCall(auth(), "GET", `/audit${query(pastWeek())}`, { token: key });
    expect((list.body as { items: unknown[] }).items).toHaveLength(3);
  });

  it("answers 404 to a member without access, 401 without a credential, and 422 for bad filters", async () => {
    const { org, member, owner, inSales } = await orgWithRecords();
    const plain = await member();
    const token = await tokenFor(setup, plain.id, org.id);
    const paths = ["/audit", `/audit/${inSales}`, "/audit/export", "/audit/retention"];
    for (const path of paths) {
      const refused = await apiCall(auth(), "GET", path, { token });
      expect(refused.status, path).toBe(404);
      expect(refused.response.headers.get("cache-control"), path).toBe("no-store");
      const anonymous = await apiCall(auth(), "GET", path);
      expect(anonymous.status, path).toBe(401);
      expect(anonymous.response.headers.get("www-authenticate"), path).toContain("Bearer");
    }
    const ownerToken = await tokenFor(setup, owner.id, org.id);
    const invalid = await apiCall(auth(), "GET", "/audit?from=yesterday", { token: ownerToken });
    expect(invalid.status).toBe(422);
    expect(invalid.body).toMatchObject({ error: "invalid", problems: [expect.any(String)] });
    const missing = await apiCall(auth(), "GET", "/audit/not-an-id", { token: ownerToken });
    expect(missing.status).toBe(404);
  });

  it("answers export_too_large over the cap", async () => {
    const { org, owner } = await orgWithRecords();
    const token = await tokenFor(setup, owner.id, org.id);
    setup.internals.limits.exportRows = 2;
    try {
      const refused = await apiCall(auth(), "GET", `/audit/export${query(pastWeek())}`, { token });
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ error: "export_too_large", message: expect.stringContaining("date range") });
    } finally {
      setup.internals.limits.exportRows = 1_000_000;
    }
  });

  it("serves an Org Owner's session while the org is scheduled for deletion", async () => {
    const { org, orgWide } = await orgWithRecords();
    const email = `owner-${Date.now()}@example.com`;
    const person = browser(auth());
    await person.post("/sign-up/email", { email, password: "correct horse battery staple", name: "Owner" });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    await worlds.make.orgMember(org.id, user?.id);
    await worlds.assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user?.id });
    await database().query("update core_platform.orgs set removed_at = now(), restorable_until = $2 where id = $1", [
      org.id,
      new Date(Date.now() + 30 * DAY),
    ]);
    const cookie = person.headers().get("cookie") ?? "";
    const withOrg = query({ ...pastWeek(), org: String(org.id) });
    const list = await apiCall(auth(), "GET", `/audit${withOrg}`, { headers: { cookie } });
    expect(list.status).toBe(200);
    expect((list.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain(orgWide);
    const detail = await apiCall(auth(), "GET", `/audit/${orgWide}?org=${org.id}`, { headers: { cookie } });
    expect(detail.status).toBe(200);
    const exported = await apiCall(auth(), "GET", `/audit/export${withOrg}`, { headers: { cookie } });
    expect(exported.status).toBe(200);
    // Without naming the org there's no current org to read.
    const current = await apiCall(auth(), "GET", "/audit", { headers: { cookie } });
    expect(current.status).toBe(404);
  });
});
