/** Helpers for the console end-to-end tests (feature 007, task T019). */
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import pg from "pg";

import { DEV_EMAIL, DEV_PASSWORD, FIXTURE_PEOPLE } from "../../examples/console/fixtures";
import { readFileSync } from "node:fs";

/** Each test is its own source, so Better Auth's per-source sign-in limits don't carry over between tests. */
export const test = base.extend({
  context: async ({ context }, use) => {
    const octet = () => Math.floor(Math.random() * 250) + 1;
    await context.setExtraHTTPHeaders({ "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}` });
    await use(context);
  },
});
export { expect };

/** The console under test, as playwright.config.ts starts it. */
export const BASE_URL = `http://localhost:${process.env.CONSOLE_E2E_PORT ?? 3200}`;

export type Kind = "owner" | keyof typeof FIXTURE_PEOPLE;

export const emailOf = (kind: Kind) => (kind === "owner" ? DEV_EMAIL : FIXTURE_PEOPLE[kind].email);

/** Signs in through the sign-in screen, then opens `then` (default: the console's root). */
export async function signInAs(page: Page, kind: Kind, then = "/") {
  await page.goto(`/sign-in?callbackURL=${encodeURIComponent(then)}`);
  await page.getByLabel("Email address").fill(emailOf(kind));
  await page.getByLabel("Password").fill(DEV_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
}

/** Signs in through the API, keeping the session cookie in the page's context: faster when the UI isn't under test. */
export async function signInFast(page: Page, kind: Kind) {
  // Its own source address, so Better Auth's per-source sign-in limit doesn't carry over between contexts.
  const octet = () => Math.floor(Math.random() * 250) + 1;
  const response = await page.request.post("/api/auth/sign-in/email", {
    data: { email: emailOf(kind), password: DEV_PASSWORD },
    headers: { origin: BASE_URL, "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}` },
  });
  expect(response.status(), await response.text()).toBe(200);
}

export const appUrl = (org: string, app: string, path = "") => `/${org}/${app}${path ? `/${path}` : ""}`;

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Axe with the WCAG 2.2 AA rules, no violations allowed (FR-038, SC-008). */
export async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`),
  ).toEqual([]);
}

/** A query against the test database, for setup the UI doesn't offer (entitlements, verified domains). */
export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.CONSOLE_E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

type RouteFile = {
  routes: { kind: string; address: string; module: string | null; action: string | null; at: "org" | "app" | null }[];
  settings: { label: string; path: string }[];
  admin: { group: string; label: string; path: string; action: string; provided: boolean; requires?: "cloud" }[];
  modules: {
    id: string;
    label: string;
    licensed: boolean;
    nav: { label: string; page: string; action: string }[];
    admin: { label: string; path: string; action: string }[];
    dashboard: { action: string } | null;
  }[];
};

/** The reference console's route table, kept current by tests/unit/console/reference-routes.test.ts. */
export const ROUTES: RouteFile = JSON.parse(readFileSync(new URL("./routes.json", import.meta.url), "utf8"));
