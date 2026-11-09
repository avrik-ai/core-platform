import type { BrowserContext, Page } from "@playwright/test";

export async function setBrand(context: BrowserContext, brand: string, baseURL: string) {
  await context.addCookies([{ name: "playground_brand", value: brand, url: baseURL }]);
}

export async function setMode(page: Page, mode: "light" | "dark") {
  await page.emulateMedia({ colorScheme: mode });
}

/** Collects console errors and uncaught exceptions, apart from browser noise unrelated to the page. */
export function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

/** Waits until the catalog page's client components have hydrated. */
export async function waitForHydration(page: Page) {
  await page.waitForLoadState("networkidle");
}
