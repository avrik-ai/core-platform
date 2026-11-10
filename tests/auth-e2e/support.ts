import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";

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
