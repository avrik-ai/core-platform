/** US1 through the screens: sign up, verify, sign out, sign in, reset (FR-001, FR-002, FR-035, SC-001). */
import { expect } from "@playwright/test";

import { expectAccessible, linkFromMail, mailCount, PASSWORD, signIn, signUp, test, uniqueEmail } from "./support";

test("signs up, verifies, signs out, signs in, resets the password and signs in again @cross-browser", async ({
  page,
}) => {
  const email = uniqueEmail("flow");
  const started = Date.now();
  let waitedForMail = 0;

  await page.goto("/sign-up");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  const mailStart = Date.now();
  const link = await linkFromMail(email);
  waitedForMail += Date.now() - mailStart;
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("identity")).toHaveText(email);
  // SC-001: from the sign-up page to a signed-in console in under 2 minutes, without the wait for email.
  expect(Date.now() - started - waitedForMail).toBeLessThan(120_000);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in/);

  await signIn(page, email);
  await expect(page.getByTestId("identity")).toHaveText(email);

  await page.context().clearCookies();
  await page.goto("/forgot-password");
  const before = mailCount(email);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Check your inbox" })).toBeVisible();
  await page.goto(await linkFromMail(email, before));
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("a brand new passphrase");
  await page.getByLabel("Confirm the new password", { exact: true }).fill("a brand new passphrase");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();

  await page.goto("/sign-in");
  await signIn(page, email, "a brand new passphrase");
  await expect(page.getByTestId("identity")).toHaveText(email);
});

test("offers only the configured social providers (FR-009)", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue with Microsoft" })).toHaveCount(0);
});

test("shows one generic error for a wrong password", async ({ page }) => {
  const email = uniqueEmail("wrong");
  await signUp(page, email);
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, email, "not the right password");
  await expect(page.locator('[data-slot="alert"]')).toHaveText("The email or password isn't right.");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
});

test("returns to the page someone was on after signing in again, and only to this site's pages", async ({ page }) => {
  const email = uniqueEmail("return");
  await signUp(page, email);
  await page.context().clearCookies();

  await page.goto("/settings/profile");
  await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fsettings%2Fprofile$/);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/settings\/profile$/);

  await page.context().clearCookies();
  await page.goto("/sign-in?callbackURL=//evil.example/steal");
  await signIn(page, email);
  await expect(page.getByTestId("identity")).toHaveText(email);
  expect(new URL(page.url()).host).toBe(new URL(test.info().project.use.baseURL ?? "http://localhost").host);
});

test("explains an expired or reused link", async ({ page }) => {
  await page.goto("/reset-password?error=INVALID_TOKEN");
  await expect(page.locator('[data-slot="alert"]')).toContainText("expired or was already used");
  await page.goto("/verify-email?error=TOKEN_EXPIRED");
  await expect(page.locator('[data-slot="alert"]')).toContainText("expired or was already used");
});

for (const mode of ["light", "dark"] as const) {
  test(`the US1 screens have no WCAG 2.2 AA violations in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    for (const path of ["/sign-in", "/sign-up", "/forgot-password", "/verify-email", "/reset-password?token=x"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expectAccessible(page);
    }
  });
}
