import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";

import { isWrite, runSealedSql } from "../support/run-sealed-sql";
import { readFileSync } from "node:fs";

/**
 * Each test is its own source, so Better Auth's per-source limits (3 sign-ins in 10 seconds) don't carry over from
 * one test to the next. The test app trusts x-forwarded-for, as Better Auth does by default.
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    const octet = () => Math.floor(Math.random() * 250) + 1;
    await context.setExtraHTTPHeaders({ "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}` });
    await use(context);
  },
});

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type Mail = { to: string; subject: string; text: string };

/** Waits for the next email to this address that the test app's consoleMailer writes, and returns its first link. */
export async function linkFromMail(to: string, after = 0): Promise<string> {
  const file = process.env.CORE_PLATFORM_MAIL_FILE ?? "";
  let link: string | undefined;
  await expect
    .poll(
      () => {
        const mails = readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Mail)
          .filter((mail) => mail.to === to.toLowerCase());
        link = mails
          .slice(after)
          .at(-1)
          ?.text.match(/https?:\/\/\S+/)?.[0];
        return link;
      },
      { timeout: 15_000 },
    )
    .toBeTruthy();
  return link ?? "";
}

export function mailCount(to: string): number {
  const file = process.env.CORE_PLATFORM_MAIL_FILE ?? "";
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .filter((line) => (JSON.parse(line) as Mail).to === to.toLowerCase()).length;
}

let counter = 0;
export function uniqueEmail(prefix: string) {
  return `${prefix}-${Date.now()}-${++counter}@example.com`;
}

export const PASSWORD = "correct horse battery staple";

/** No WCAG 2.2 AA violations on this page. */
export async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    violations.map((violation) => ({
      rule: violation.id,
      targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

/** Signs up through the screens and follows the verification link. */
export async function signUp(page: Page, email: string, password = PASSWORD) {
  await page.goto("/sign-up");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await linkFromMail(email));
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
}

export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Runs SQL against the test app's database, to set up orgs and memberships the screens can't create yet. */
export async function sql<Row = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<Row[]> {
  // Writes are sealed as the platform's own are (docs/security.md); a row written by plain SQL wouldn't verify.
  if (isWrite(text)) return runSealedSql<Row>(process.env.AUTH_E2E_DATABASE_URL ?? "", text, values);
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.AUTH_E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as Row[];
  } finally {
    await client.end();
  }
}

/** Creates an org and makes the person an active member of it. */
export async function joinOrg(email: string, name: string): Promise<string> {
  const [org] = await sql<{ id: string }>(
    "insert into core_platform.orgs (id, name, slug) values (gen_random_uuid(), $1, $2) returning id",
    [name, `${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${Date.now()}`],
  );
  await sql(
    `insert into core_platform.org_members (id, org_id, user_id)
     select gen_random_uuid(), $1, id from core_platform.users where email = $2`,
    [org?.id, email.toLowerCase()],
  );
  return String(org?.id);
}

/** Makes an org the session's current one, through the choose-org screen. */
export async function chooseOrg(page: Page, name: string) {
  await page.goto("/choose-org");
  await page.getByRole("button", { name: `Choose ${name}` }).click();
  await expect(page).not.toHaveURL(/choose-org/);
}

/** Creates an App in an org and returns its id. */
export async function createApp(orgId: string, name: string): Promise<string> {
  const [app] = await sql<{ id: string }>(
    `insert into core_platform.apps (id, org_id, name, slug, enabled_modules)
     values (gen_random_uuid(), $1, $2, $3, '["demo"]') returning id`,
    [orgId, name, `${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${Date.now()}`],
  );
  return String(app?.id);
}

/** Gives a person a built-in role, such as "demo:viewer", for the whole org or one App (004). */
export async function assignRole(orgId: string, email: string, builtinKey: string, appId?: string) {
  await sql(
    `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, app_id)
     select gen_random_uuid(), $1, r.id, 'user', u.id, $4
       from core_platform.roles r, core_platform.users u where r.builtin_key = $2 and u.email = $3`,
    [orgId, builtinKey, email.toLowerCase(), appId ?? null],
  );
}

/** Fails the test if any response the browser receives contains Cedar policy text (SC-008). */
export function forbidPolicyText(page: Page) {
  const leaks: string[] = [];
  page.on("response", async (response) => {
    try {
      const text = await response.text();
      if (/\b(permit|forbid) \(/.test(text)) leaks.push(response.url());
    } catch {
      // Redirects and aborted requests have no body.
    }
  });
  return () => expect(leaks).toEqual([]);
}

/** An Org Owner with an App "Sales", signed in with the org current, and a second member of the org (004). */
export async function ownerWithMember(page: Page, prefix: string) {
  const memberEmail = uniqueEmail(`${prefix}-member`);
  await signUp(page, memberEmail);
  await page.context().clearCookies();
  const ownerEmail = uniqueEmail(`${prefix}-owner`);
  await signUp(page, ownerEmail);
  const orgName = `Org ${prefix} ${Date.now()}`;
  const org = await joinOrg(ownerEmail, orgName);
  await sql(
    `insert into core_platform.org_members (id, org_id, user_id)
     select gen_random_uuid(), $1, id from core_platform.users where email = $2`,
    [org, memberEmail.toLowerCase()],
  );
  const app = await createApp(org, "Sales");
  await assignRole(org, ownerEmail, "platform:org-owner");
  // The test extension's rule kinds are licensed with its feature (feature 012), so adding conditions needs it.
  await sql(
    `insert into core_platform.entitlements (id, org_id, module_id, expires_at, grace_days, read_only_days)
     values (gen_random_uuid(), $1, 'test-enterprise', now() + interval '365 days', 0, 30)`,
    [org],
  );
  await chooseOrg(page, orgName);
  return { org, app, orgName, ownerEmail, memberEmail };
}

/** Calls an authorization route with the page's session, as the screens do. */
export async function authzApi(page: Page, method: "GET" | "POST" | "PUT", path: string, data?: unknown) {
  const response = await page.request.fetch(`/api/core-platform/v1/authz${path}`, {
    method,
    headers: { origin: new URL(page.url()).origin, "content-type": "application/json" },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

/** Asserts a success criterion's time limit, and prints the time with the browser for the quickstart's Results. */
export function expectWithin(label: string, started: number, limit: number) {
  const elapsed = Date.now() - started;
  console.log(`${label} (${test.info().project.name}): ${(elapsed / 1000).toFixed(1)} s`);
  expect(elapsed).toBeLessThan(limit);
}

/** A new 12-digit AWS account number. */
export function awsAccount() {
  return String(200_000_000_000 + Math.floor(Math.random() * 99_999_999_999));
}

/** Changes how a simulated AWS role answers from now on (006 research R16), through the test app's route. */
export async function simulateRole(page: Page, roleArn: string, behavior: Record<string, unknown>) {
  const response = await page.request.post("/api/test/cloud-simulator", { data: { roleArn, behavior } });
  expect(response.status()).toBe(204);
}

/** Connects a simulated AWS account through the connect sheet, as a cloud admin (006 US1). Leaves its sheet open. */
export async function connectThroughScreen(
  page: Page,
  input: { name: string; account: string; role?: string; apps?: string[] },
) {
  await page.goto("/admin/cloud/accounts");
  await page.getByRole("button", { name: "Connect an account" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill(input.name);
  await sheet.getByLabel("AWS account number (optional)").fill(input.account);
  if (input.apps?.length) {
    await sheet.getByLabel("Only the Apps I choose").check();
    for (const app of input.apps) await sheet.getByLabel(app, { exact: true }).check();
  }
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("External ID", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "I've created the role" }).click();
  await sheet.getByLabel("Role ARN").fill(`arn:aws:iam::${input.account}:role/${input.role ?? "avrik-access"}`);
  await sheet.getByRole("button", { name: "Connect", exact: true }).click();
}

/** Seeds a service account for the org, or for one App (008), and returns its id. */
export async function seedServiceAccount(orgId: string, name: string, appId?: string): Promise<string> {
  const [account] = await sql<{ id: string }>(
    `insert into core_platform.service_accounts (id, org_id, name, description, app_id)
     values (gen_random_uuid(), $1, $2, $3, $4) returning id`,
    [orgId, name, `Seeded for the end-to-end tests: ${name}`, appId ?? null],
  );
  return String(account?.id);
}

/** Gives a service account a built-in role, for the whole org or one App (008). */
export async function assignServiceAccountRole(orgId: string, accountId: string, builtinKey: string, appId?: string) {
  await sql(
    `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, service_account_id, app_id)
     select gen_random_uuid(), $1, r.id, 'service_account', $2, $4 from core_platform.roles r where r.builtin_key = $3`,
    [orgId, accountId, builtinKey, appId ?? null],
  );
}

/**
 * The service accounts demo (008 T027): an org service account, one in Sales and one in a second App, Support, with
 * roles. Returns their ids and Support's.
 */
export async function seedServiceAccounts(orgId: string, salesId: string) {
  const supportId = await createApp(orgId, "Support");
  const pipeline = await seedServiceAccount(orgId, "Org pipeline");
  const salesAgent = await seedServiceAccount(orgId, "Sales agent", salesId);
  const supportBot = await seedServiceAccount(orgId, "Support bot", supportId);
  await assignServiceAccountRole(orgId, pipeline, "platform:auditor");
  await assignServiceAccountRole(orgId, salesAgent, "demo:viewer", salesId);
  await assignServiceAccountRole(orgId, supportBot, "demo:viewer", supportId);
  return { supportId, pipeline, salesAgent, supportBot };
}

/** Calls the versioned API with a key, as an agent or pipeline would (008), from the test rather than the browser. */
export async function withKey(key: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const base = String(test.info().project.use.baseURL);
  return fetch(new URL(`/api/core-platform/v1${path}`, base), {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${key}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** Signs out, then signs in as someone else with the org current. */
export async function switchTo(page: Page, email: string, orgName: string) {
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, email);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);
}

/**
 * The audit log demo (008 T039): records in the last hour for the org, among them a person since removed (their
 * records keep the email recorded), a list-page decision with two items, a service account named `=1+1` (a CSV
 * formula), and a denial in a second App, Support. Returns the removed person and Support's id.
 */
export async function seedAuditActivity(orgId: string, salesId: string) {
  const formerEmail = uniqueEmail("former-admin");
  const [former] = await sql<{ id: string }>(
    `insert into core_platform.users (id, email, name, removed_at)
     values (gen_random_uuid(), $1, 'Former Admin', now()) returning id`,
    [formerEmail],
  );
  const supportId = await createApp(orgId, "Support");
  const record = (values: unknown[]) =>
    sql(
      `insert into core_platform.audit_log
         (id, at, org_id, app_id, kind, actor_type, actor_id, actor_label, action, resource_type, resource_id,
          decision, source, details)
       values (gen_random_uuid(), now() - make_interval(mins => $1::int), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
          $13::jsonb)`,
      values,
    );
  const formerId = String(former?.id);
  await record([
    60,
    orgId,
    null,
    "admin_change",
    "user",
    formerId,
    formerEmail,
    "platform:team:created",
    "platform::Team",
    "00000000-0000-4000-8000-000000000001",
    null,
    "console",
    JSON.stringify({ name: "Launch team", after: { name: "Launch team", description: null } }),
  ]);
  await record([
    40,
    orgId,
    salesId,
    "authorization",
    "service_account",
    "00000000-0000-4000-8000-0000000000aa",
    "=1+1",
    "demo:project:read",
    null,
    null,
    "allow",
    "api",
    JSON.stringify({
      items: [
        { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-1", allowed: true, policies: [] },
        { action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-2", allowed: false, policies: [] },
      ],
    }),
  ]);
  await record([
    20,
    orgId,
    salesId,
    "authorization",
    "user",
    formerId,
    formerEmail,
    "demo:project:delete",
    "demo::Project",
    "p-9",
    "deny",
    "console",
    JSON.stringify({
      reasons: [
        { policy: "seeded", kind: "rule", role: "Demo Viewer", permissionSet: "Demo Viewer", rule: "View projects" },
      ],
    }),
  ]);
  await record([
    10,
    orgId,
    supportId,
    "authorization",
    "user",
    formerId,
    formerEmail,
    "demo:project:read",
    "demo::Project",
    "support-secret-project",
    "deny",
    "console",
    JSON.stringify({}),
  ]);
  return { formerEmail, formerId, supportId };
}
