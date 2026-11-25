/** Helpers for the console end-to-end tests (feature 007, task T019). */
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import type { JWK } from "jose";
import pg from "pg";
import { v5 } from "uuid";

import { DEV_EMAIL, DEV_PASSWORD, FIXTURE_PEOPLE } from "../../examples/console/fixtures";
import { datedClaims, type LicenseClaims, signerFromJwk } from "../support/license-signer";
import { isWrite, runSealedSql } from "../support/run-sealed-sql";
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
  // Writes are sealed as the console's own are (docs/security.md); a row written by plain SQL wouldn't verify.
  if (isWrite(text)) return runSealedSql<T>(process.env.CONSOLE_E2E_DATABASE_URL ?? "", text, values);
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

/**
 * Signs a license key with the run's test key pair (feature 009, research R15). The private key comes from
 * CONSOLE_E2E_LICENSE_SIGNER, which playwright.config.ts sets in memory.
 */
export async function signKey(claims: LicenseClaims): Promise<string> {
  const jwk = JSON.parse(process.env.CONSOLE_E2E_LICENSE_SIGNER ?? "null") as (JWK & { kid: string }) | null;
  if (!jwk) throw new Error("CONSOLE_E2E_LICENSE_SIGNER isn't set: run through playwright.config.ts.");
  return (await signerFromJwk(jwk)).sign(claims);
}

/** Claims for the seeded `demo` org, with an end `endsInDays` from now (negative for the past). */
export async function demoClaims(endsInDays: number, overrides: Partial<LicenseClaims> = {}): Promise<LicenseClaims> {
  const [org] = await sql<{ id: string }>("select id from core_platform.orgs where slug = 'demo'");
  return datedClaims(new Date(), endsInDays, { scope: { org: String(org?.id) }, ...overrides });
}

/** A built-in role's id, as src/server/authz/builtins.ts derives it (feature 004). */
export const builtInRoleId = (key: string) => v5(`core-platform:role:${key}`, "4b1d0c4e-5d0a-4c3a-9a77-6d2f0f6c1a10");

export const demoOrgId = async () =>
  String((await sql<{ id: string }>("select id from core_platform.orgs where slug = 'demo'"))[0]?.id);

/** Stores a signed key as demo's license key, as License and modules would. The gate verifies it again. */
export async function insertDemoKey(endsInDays: number, overrides: Partial<LicenseClaims> = {}): Promise<string> {
  const claims = await demoClaims(endsInDays, overrides);
  const key = await signKey(claims);
  const orgId = await demoOrgId();
  await sql("delete from core_platform.licenses where org_id = $1", [orgId]);
  await sql(
    `insert into core_platform.licenses (id, org_id, key, license_id, customer, edition, starts_at, ends_at, claims)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, to_timestamp($6), to_timestamp($7), '{}')`,
    [orgId, key, claims.jti, claims.customer, claims.edition, claims.nbf, claims.exp],
  );
  return key;
}

/** A billing grant for demo, with any extra columns. */
export async function grantDemo(
  row: { module?: string; endsInDays?: number | null; limits?: object; extra?: string } = {},
) {
  const orgId = await demoOrgId();
  await sql(
    `insert into core_platform.entitlements (id, org_id, module_id, expires_at, limits)
     values (gen_random_uuid(), $1, $2, $3, $4)
     on conflict (org_id, module_id) do update set expires_at = excluded.expires_at, limits = excluded.limits`,
    [
      orgId,
      row.module ?? "reports",
      row.endsInDays === undefined || row.endsInDays === null
        ? null
        : new Date(Date.now() + row.endsInDays * 86_400_000),
      JSON.stringify(row.limits ?? {}),
    ],
  );
}

/** Back to the seed's state: demo has Reports on in Sales, with no key, grant or seats. */
export async function clearDemoLicensing() {
  const orgId = await demoOrgId();
  await sql("delete from core_platform.licenses where org_id = $1 or org_id is null", [orgId]);
  await sql("delete from core_platform.entitlements where org_id = $1", [orgId]);
  await sql("delete from core_platform.module_seats where org_id = $1", [orgId]);
  await sql("delete from core_platform.license_notices where org_id = $1", [orgId]);
}
