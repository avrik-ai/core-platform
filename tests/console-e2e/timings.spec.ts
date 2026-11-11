/**
 * The console's timing targets (feature 007, task T084), measured against a production build. It runs only with
 * CONSOLE_E2E_TIMINGS=1, alone (`pnpm ci:local --only=console-timings`), so other tests don't skew it:
 * - SC-004: the first page after sign-in in under 2 s, and page to page in under 1 s, as the 95th percentile of 20 runs;
 * - SC-006: for a person with 1,000 Apps, opening the palette, typing part of an App's name and opening it, in under 5 s.
 * Each prints its measurements, which the quickstart's Results record.
 */
import type { Browser, Page } from "@playwright/test";

import { DEV_EMAIL, DEV_PASSWORD, LARGE_PERSON } from "../../examples/console/fixtures";
import { clearDemoLicensing, demoOrgId, expect, insertDemoKey, sql, test } from "./support";

test.skip(!process.env.CONSOLE_E2E_TIMINGS, "Run with CONSOLE_E2E_TIMINGS=1, alone.");
test.describe.configure({ mode: "serial" });

const RUNS = 20;

const p95 = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
};

const summary = (values: number[]) =>
  `p50 ${Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0)} ms, p95 ${Math.round(p95(values))} ms, max ${Math.round(Math.max(...values))} ms`;

/** A fresh browser context with its own source address, so the sign-in rate limit doesn't carry over between runs. */
async function freshPage(browser: Browser): Promise<Page> {
  const octet = () => Math.floor(Math.random() * 250) + 1;
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}` },
  });
  return context.newPage();
}

async function signInThroughTheScreen(page: Page, email: string, then: string) {
  await page.goto(`/sign-in?callbackURL=${encodeURIComponent(then)}`);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(DEV_PASSWORD);
}

test("SC-004: the first page after sign-in, and page to page", async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  // Warm the server's caches and compiled routes once, as a running console's would be.
  const warm = await freshPage(browser);
  await signInThroughTheScreen(warm, DEV_EMAIL, "/demo/sales/notes/notes");
  await warm.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(warm.getByText("Notes in this App")).toBeVisible();
  await warm.context().close();

  const first: number[] = [];
  const next: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const page = await freshPage(browser);
    await signInThroughTheScreen(page, DEV_EMAIL, "/demo/sales/notes/notes");
    let start = Date.now();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Notes in this App")).toBeVisible();
    first.push(Date.now() - start);

    start = Date.now();
    await page.locator("[data-sidebar=sidebar]").getByRole("link", { name: "Notebooks" }).click();
    await expect(page.getByText("The notebooks in this App.")).toBeVisible();
    next.push(Date.now() - start);
    await page.context().close();
  }
  console.log(`SC-004 first page after sign-in (${RUNS} runs): ${summary(first)}`);
  console.log(`SC-004 page to page (${RUNS} runs): ${summary(next)}`);
  expect(p95(first)).toBeLessThan(2000);
  expect(p95(next)).toBeLessThan(1000);
});

test("SC-006: the palette finds and opens one of 1,000 Apps", async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const page = await freshPage(browser);
  const home = `/${LARGE_PERSON.org}/app-0001/home`;
  await signInThroughTheScreen(page, LARGE_PERSON.email, home);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(`**${home}`);
  await page.waitForLoadState("networkidle");

  const runs: number[] = [];
  for (const target of ["0777", "0142", "0999"]) {
    const start = Date.now();
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").fill(target);
    const option = dialog.getByRole("option", { name: new RegExp(`App ${target}`) }).first();
    await expect(option).toBeVisible();
    await option.click();
    await page.waitForURL(new RegExp(`/${LARGE_PERSON.org}/app-${target}(/|$)`));
    await expect(page.locator("[data-testid=console-content]")).toBeVisible();
    runs.push(Date.now() - start);
  }
  console.log(`SC-006 palette, 1,000 Apps (${runs.length} runs): ${summary(runs)}`);
  for (const value of runs) expect(value).toBeLessThan(5000);
});

test("SC-008: a paid module's page with a key, a seat limit and 50 seats, against a free module's", async ({
  browser,
}) => {
  test.setTimeout(10 * 60_000);
  const orgId = await demoOrgId();
  await clearDemoLicensing();
  await insertDemoKey(365, { modules: { reports: { seats: 60 } } });
  // 50 seat holders: 49 extra members, and the signed-in Org Owner.
  await sql(
    `insert into core_platform.users (id, email, name, email_verified)
     select gen_random_uuid(), 'seat-' || n || '@example.com', 'Seat ' || n, true from generate_series(1, 49) n
     on conflict do nothing`,
  );
  await sql(
    `insert into core_platform.org_members (id, org_id, user_id, status)
     select gen_random_uuid(), $1, id, 'active' from core_platform.users where email like 'seat-%@example.com'
     on conflict do nothing`,
    [orgId],
  );
  await sql(
    `insert into core_platform.module_seats (org_id, module_id, user_id)
     select $1, 'reports', id from core_platform.users where email like 'seat-%@example.com' or email = $2
     on conflict do nothing`,
    [orgId, DEV_EMAIL],
  );
  try {
    const page = await freshPage(browser);
    await signInThroughTheScreen(page, DEV_EMAIL, "/demo/sales/notes/notes");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Notes in this App")).toBeVisible();
    const time = async (address: string, text: string) => {
      const start = Date.now();
      await page.goto(address);
      await expect(page.getByText(text)).toBeVisible();
      return Date.now() - start;
    };
    // Warm both routes once.
    await time("/demo/sales/reports/reports", "Usage reports for Sales.");
    await time("/demo/sales/notes/notes", "Notes in this App");
    const paidTimes: number[] = [];
    const freeTimes: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      paidTimes.push(await time("/demo/sales/reports/reports", "Usage reports for Sales."));
      freeTimes.push(await time("/demo/sales/notes/notes", "Notes in this App"));
    }
    const added = p95(paidTimes) - p95(freeTimes);
    console.log(
      `SC-008 paid module: ${summary(paidTimes)}; free module: ${summary(freeTimes)}; added p95 ${Math.round(added)} ms`,
    );
    expect(added).toBeLessThan(50);
    await page.context().close();
  } finally {
    await clearDemoLicensing();
  }
});
