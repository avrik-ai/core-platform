/**
 * The generated authorization matrix (feature 007, task T046, FR-039, SC-002). Cases come from the reference console's
 * route table (routes.json, kept current by a unit test): every page, dashboard, Admin item and settings tab, for each
 * of: no role, a role only in another App, the module off, no entitlement (paid modules), another org, and allowed.
 * Each must answer 404, an unavailable screen or 200, and anything refused must also be missing from the sidebar.
 *
 * Feature 009 (FR-043, SC-003): paid modules' routes also run in every license stage: read-only, locked, without a
 * seat and over the App limit. Not licensed is hidden from the menus; locked, no seat and over the limit stay in them,
 * leading to their screen (FR-017a).
 */
import type { APIRequestContext, Page } from "@playwright/test";

import { clearDemoLicensing, expect, grantDemo, type Kind, ROUTES, signInFast, sql, test } from "./support";

type Variant = "upgrade" | "renew" | "no-seat" | "over-limit";
type Expect = 200 | 404 | Variant;
/** Paid module states, each set up before its cases. */
type Stage = "read-only" | "locked" | "no-seat" | "over-limit";
const STAGES: Stage[] = ["read-only", "locked", "no-seat", "over-limit"];
const LISTED: ReadonlySet<Expect> = new Set(["renew", "no-seat", "over-limit"]);
type Case = {
  route: (typeof ROUTES.routes)[number];
  who: string;
  kind: Kind;
  org: string;
  app: string;
  expect: Expect;
};

const paid = new Set(ROUTES.modules.filter((module) => module.licensed).map((module) => module.id));
const UUID = "00000000-0000-7000-8000-000000000000";

/** A concrete address for a route, in an org and App. */
function addressOf(address: string, org: string, app: string, noteId: string) {
  return address
    .replace("{org}", org)
    .replace("{app}", app)
    .replace("[id]", noteId)
    .replace(/\[\.\.\.[^\]]+\]/, "x")
    .replace(/\[[^\]]+\]/g, UUID);
}

function casesFor(route: Case["route"]): Omit<Case, "route">[] {
  if (route.kind === "identity") return [];
  const out: Omit<Case, "route">[] = [];
  const isPaid = route.module !== null && paid.has(route.module);
  const own = route.kind === "settings";
  // Allowed: the Org Owner, who also holds every module's Owner role (examples/console/seed.ts).
  out.push({ who: "allowed", kind: "owner", org: "demo", app: "sales", expect: isPaid ? "upgrade" : 200 });
  // Another org: an address in an org the person doesn't belong to.
  out.push({ who: "other org", kind: "owner", org: "other", app: "sales", expect: 404 });
  if (own) {
    out.push({ who: "no role", kind: "noRoles", org: "demo", app: "sales", expect: 200 });
    return out;
  }
  if (route.at === "app" || route.kind === "app-home") {
    out.push({ who: "no role", kind: "noRoles", org: "demo", app: "sales", expect: 404 });
    out.push({ who: "role in another App", kind: "notesViewerInSales", org: "demo", app: "marketing", expect: 404 });
    if (route.module === "notes") {
      out.push({ who: "module off", kind: "owner", org: "demo", app: "marketing", expect: 404 });
    }
  } else {
    out.push({ who: "no role", kind: "noRoles", org: "demo", app: "sales", expect: isPaid ? "upgrade" : 404 });
  }
  if (isPaid) {
    out.push({ who: "no entitlement", kind: "owner", org: "demo", app: "sales", expect: "upgrade" });
    const inApp = route.at === "app";
    const stageExpect: Record<Stage, Expect> = {
      "read-only": 200,
      locked: "renew",
      "no-seat": "no-seat",
      // The App limit applies in Apps; the module's org-level Admin pages still open.
      "over-limit": inApp ? "over-limit" : 200,
    };
    for (const stage of STAGES)
      out.push({ who: stage, kind: "owner", org: "demo", app: "sales", expect: stageExpect[stage] });
  }
  return out;
}

const CASES: Case[] = ROUTES.routes.flatMap((route) => casesFor(route).map((item) => ({ route, ...item })));

async function outcome(request: APIRequestContext, address: string): Promise<Expect | number> {
  const response = await request.get(address, { maxRedirects: 0 });
  const body = await response.text();
  const variant = body.match(/data-testid="module-not-included"[^>]*data-variant="([a-z-]+)"/)?.[1];
  if (response.status() === 200 && variant) return variant as Variant;
  return response.status();
}

/** Sets demo's licensing for a stage of Reports, the reference console's paid module (feature 009). */
async function setStage(stage: Stage | null, apps: { demo: string; sales: string }) {
  await clearDemoLicensing();
  await sql(
    "update core_platform.apps set enabled_modules = enabled_modules - 'reports', modules_enabled_at = modules_enabled_at - 'reports' where id = $1",
    [apps.demo],
  );
  if (stage === null) return;
  if (stage === "read-only") await grantDemo({ endsInDays: -20 });
  if (stage === "locked") await grantDemo({ endsInDays: -50 });
  if (stage === "no-seat") await grantDemo({ limits: { seats: 1 } });
  if (stage === "over-limit") {
    await grantDemo({ limits: { apps: 1 } });
    // The Demo App turned Reports on first, so Sales is over the limit.
    await sql(`update core_platform.apps set enabled_modules = enabled_modules || '["reports"]'::jsonb where id = $1`, [
      apps.demo,
    ]);
    await sql(
      `update core_platform.apps set modules_enabled_at = modules_enabled_at || jsonb_build_object('reports', '2020-01-01T00:00:00.000Z') where id = $1`,
      [apps.demo],
    );
    await sql(
      `update core_platform.apps set modules_enabled_at = modules_enabled_at || jsonb_build_object('reports', '2030-01-01T00:00:00.000Z') where id = $1`,
      [apps.sales],
    );
  }
}

async function sidebarLinks(page: Page, org: string, app: string): Promise<Set<string>> {
  await page.goto(`/${org}/${app}/home`);
  const hrefs = await page
    .locator("[data-sidebar=sidebar] a[href]")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
  return new Set(hrefs);
}

test("every page, dashboard, Admin item and settings tab refuses whoever lacks a gate (SC-002)", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  expect(CASES.length).toBeGreaterThan(40);
  const [note] = await sql<{ id: string }>(
    "select n.id from notes.notes n join core_platform.apps a on a.id = n.app_id where a.slug = 'sales' and n.visibility = 'shared' limit 1",
  );
  const [marketing] = await sql<{ id: string; enabled_modules: string[] }>(
    "select a.id, a.enabled_modules from core_platform.apps a join core_platform.orgs o on o.id = a.org_id where o.slug = 'demo' and a.slug = 'marketing'",
  );
  const [demoApp] = await sql<{ id: string }>(
    "select a.id from core_platform.apps a join core_platform.orgs o on o.id = a.org_id where o.slug = 'demo' and a.slug = 'demo-app'",
  );
  const [salesApp] = await sql<{ id: string }>(
    "select a.id from core_platform.apps a join core_platform.orgs o on o.id = a.org_id where o.slug = 'demo' and a.slug = 'sales'",
  );
  const appIds = { demo: String(demoApp?.id), sales: String(salesApp?.id) };
  const exercised = new Set<Case>();
  const failures: string[] = [];
  try {
    for (const kind of [...new Set(CASES.map((item) => item.kind))]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await signInFast(page, kind);
      for (const who of [...new Set(CASES.filter((item) => item.kind === kind).map((item) => item.who))]) {
        // The "module off" cases need Notes off in Marketing; everyone else sees the seeded state.
        const notesOff = who === "module off";
        await sql("update core_platform.apps set enabled_modules = $2 where id = $1", [
          marketing?.id,
          JSON.stringify(
            notesOff
              ? (marketing?.enabled_modules ?? []).filter((module) => module !== "notes")
              : (marketing?.enabled_modules ?? []),
          ),
        ]);
        await setStage((STAGES as string[]).includes(who) ? (who as Stage) : null, appIds);
        const cases = CASES.filter((item) => item.kind === kind && item.who === who);
        const first = cases[0] as Case;
        const shown =
          first.expect === 200 || first.org === "demo" ? await sidebarLinks(page, "demo", "sales") : new Set();
        for (const item of cases) {
          const address = addressOf(item.route.address, item.org, item.app, note?.id ?? UUID);
          const got = await outcome(page.request, address);
          if (got !== item.expect)
            failures.push(`${item.who} (${item.kind}) ${address}: expected ${item.expect}, got ${got}`);
          const navItem = item.route.kind === "module-page";
          if (LISTED.has(item.expect)) {
            if (navItem && !shown.has(address))
              failures.push(`${item.who} ${address}: should stay in the sidebar (FR-017a)`);
          } else if (item.expect !== 200 && shown.has(address)) {
            failures.push(`${item.who} ${address}: refused but in the sidebar`);
          }
          exercised.add(item);
        }
      }
      await context.close();
    }
  } finally {
    await setStage(null, appIds);
    await sql("update core_platform.apps set enabled_modules = $2 where id = $1", [
      marketing?.id,
      JSON.stringify(marketing?.enabled_modules ?? []),
    ]);
  }
  expect(failures).toEqual([]);
  expect(exercised.size).toBe(CASES.length);
});
