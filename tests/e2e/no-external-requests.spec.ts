import { expect, test } from "@playwright/test";

import { catalog, REFERENCE_SCREENS } from "./support/catalog";
import { waitForHydration } from "./support/helpers";

test("no page requests anything outside localhost, including analytics", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const local = new URL(baseURL as string).host;
  const external: string[] = [];
  const api: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.host !== local) external.push(request.url());
    // The playground has no API: the console page's shell gets mock data instead (feature 007, T079).
    if (url.host === local && url.pathname.startsWith("/api/")) api.push(request.url());
  });

  const paths = [
    "/",
    "/screens",
    "/console",
    "/console?view=settings",
    ...REFERENCE_SCREENS.map((screen) => screen.path),
    ...catalog.map((entry) => `/components/${entry.slug}`),
  ];
  for (const path of paths) {
    await page.goto(path);
    await waitForHydration(page);
  }
  expect(external).toEqual([]);
  expect(api).toEqual([]);
});
