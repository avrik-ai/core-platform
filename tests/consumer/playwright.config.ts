import { defineConfig, devices } from "@playwright/test";

/** scripts/test-consumer.ts starts the built fixture and passes its address in CONSUMER_URL. */
export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  use: {
    baseURL: process.env.CONSUMER_URL ?? "http://localhost:3100",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
