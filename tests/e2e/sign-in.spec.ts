import { expect, test } from "@playwright/test";

import { waitForHydration } from "./support/helpers";

const PASSWORD = "not-a-real-password-8431";

test.describe("sign-in preview @cross-browser", () => {
  test("matches the template's two-column layout at desktop width", async ({ page }) => {
    await page.goto("/screens/sign-in");
    await expect(page.getByTestId("auth-panel")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sign in to your account" })).toBeVisible();
  });

  test("submitting authenticates nothing, stores nothing and never shows the password", async ({ page, context }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") requests.push(`${request.method()} ${request.url()}`);
    });
    await page.goto("/screens/sign-in");
    await waitForHydration(page);
    const cookiesBefore = (await context.cookies()).map((cookie) => cookie.name);
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });

    await page.getByLabel("Email address").fill("name@example.com");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(page.getByTestId("sign-in-notice")).toBeVisible();
    await expect(page.getByTestId("sign-in-notice")).toContainText("Preview only");
    await expect(page.getByLabel("Password")).toHaveValue("");

    const html = await page.content();
    expect(html).not.toContain(PASSWORD);
    expect(await page.locator("body").innerText()).not.toContain(PASSWORD);

    expect((await context.cookies()).map((cookie) => cookie.name)).toEqual(cookiesBefore);
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain("name@example.com");
    expect(requests).toEqual([]);
    await expect(page).toHaveURL(/\/screens\/sign-in$/);
  });

  test("validates before showing the notice", async ({ page }) => {
    await page.goto("/screens/sign-in");
    await waitForHydration(page);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByTestId("sign-in-notice")).toHaveCount(0);
  });
});
