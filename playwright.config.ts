import { defineConfig, devices } from "@playwright/test";

// 1920x947 is a 1080p display minus typical browser chrome (research R12).
const viewport = { width: 1920, height: 947 };
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3000);

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  // Too many parallel browsers distort the 1-second performance checks (SC-007).
  workers: process.env.CI ? 2 : undefined,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    viewport,
  },
  // Visual snapshots run only on Chromium and only in the pinned Playwright 1.65 container, because font
  // rendering differs across engines and hosts (research R19).
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.002 },
  },
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport }, grep: /@cross-browser/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport }, grep: /@cross-browser/ },
  ],
  webServer: {
    command: process.env.PLAYWRIGHT_DEV
      ? `./node_modules/.bin/next dev -p ${port}`
      : `./node_modules/.bin/next build && ./node_modules/.bin/next start -p ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
  },
});
