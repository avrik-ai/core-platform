/**
 * US7 through the screens (005 task T062, quickstart scenario 17, SC-009): a person changes their profile, ends another
 * browser's session, and creates, uses, rotates and revokes a personal token, each in under a minute.
 */
import { expect } from "@playwright/test";

import { chooseOrg, expectWithin, joinOrg, PASSWORD, signIn, signUp, test, uniqueEmail } from "./support";

test("a member manages their profile, sessions and tokens @cross-browser", async ({ page, browser }) => {
  const email = uniqueEmail("settings");
  await signUp(page, email);
  const orgName = `Org settings ${Date.now()}`;
  await joinOrg(email, orgName);
  await chooseOrg(page, orgName);

  await page.goto("/settings/profile");
  await page.getByLabel("Name", { exact: true }).fill("Grace Hopper");
  await page.getByLabel("Time zone").selectOption("America/New_York");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");

  // A second browser signs in; the first ends that session.
  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto("/sign-in");
  await signIn(second, email, PASSWORD);
  await expect(second).not.toHaveURL(/sign-in/);
  let started = Date.now();
  await page.goto("/settings/security");
  await page
    .getByRole("button", { name: /^End the session on/ })
    .first()
    .click();
  await expect(page.getByRole("button", { name: /^End the session on/ })).toHaveCount(0);
  expectWithin("SC-009 end another session", started, 60_000);
  await second.goto("/settings/profile");
  await expect(second).toHaveURL(/sign-in/);
  await other.close();

  // A token: created, used, rotated, revoked.
  started = Date.now();
  await page.goto("/settings/tokens");
  await page.getByRole("button", { name: "New token" }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("Laptop");
  await page.getByRole("dialog").getByRole("button", { name: "Create token" }).click();
  const token = (await page.getByTestId("new-token").textContent()) ?? "";
  expect(token).toMatch(/^acp_/);
  const call = (value: string) =>
    page.request.get("/api/core-platform/v1/me/home", { headers: { authorization: `Bearer ${value}` } });
  expect((await call(token)).status()).toBe(200);

  await page.getByRole("button", { name: "Actions for Laptop" }).click();
  await page.getByRole("menuitem", { name: "Rotate" }).click();
  await expect(page.getByTestId("new-token")).not.toHaveText(token);
  const rotated = (await page.getByTestId("new-token").textContent()) ?? "";
  expect((await call(token)).status()).toBe(401);
  expect((await call(rotated)).status()).toBe(200);

  await page.getByRole("button", { name: "Actions for Laptop" }).click();
  // The row leaves the list before the request ends, so wait for the revoke itself before trying the token.
  const revoked = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && response.url().includes("/me/tokens/"),
  );
  await page.getByRole("menuitem", { name: "Revoke" }).click();
  expect((await revoked).status()).toBe(204);
  await expect(page.getByRole("button", { name: "Actions for Laptop" })).toHaveCount(0);
  expect((await call(rotated)).status()).toBe(401);
  expectWithin("SC-009 token created, used, rotated and revoked", started, 60_000);

  await page.goto("/settings/access");
  await expect(page.getByRole("main").getByText(orgName)).toBeVisible();
});
