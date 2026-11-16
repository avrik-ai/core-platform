/**
 * A sign-in option from an extension (feature 012, task T036), with the test extension the auth test app loads when
 * CORE_PLATFORM_TEST_EXTENSIONS=1: its option is on the sign-in screen and signs the person in, and once a sign-in
 * requirement names it, password sign-in for that domain sends the person to it instead.
 */
import { expect } from "@playwright/test";

import { expectAccessible, joinOrg, PASSWORD, signIn, signUp, sql, test } from "./support";

const domainOf = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.test`;

test("signs in through the extension's option", async ({ page }) => {
  const email = `ana@${domainOf("option")}`;
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with test SSO" }).click();
  await page.getByLabel("Work email").fill(email);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("identity")).toHaveText(email);
});

test("sends password sign-in to the provider once the domain requires it", async ({ page }) => {
  const domain = domainOf("required");
  const email = `bo@${domain}`;
  await signUp(page, email);
  const orgId = await joinOrg(email, `Required ${domain}`);
  await sql(
    "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'test-sso')",
    [orgId, domain],
  );
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, email, PASSWORD);
  await expect(page.getByText("Your organization requires single sign-on.", { exact: false })).toBeVisible();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("identity")).toHaveText(email);
});
