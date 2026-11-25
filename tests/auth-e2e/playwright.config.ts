/**
 * `pnpm test:auth-e2e`: the authentication screens against the test app and a real database (research R18). Set
 * DATABASE_URL to a Postgres server whose user can create databases; the tests use their own database on it.
 */
import { defineConfig, devices } from "@playwright/test";

import { TEST_MASTER_KEY } from "../fixtures/trust/test-key";
import { sealedSqlServer } from "../support/run-sealed-sql";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const port = Number(process.env.AUTH_E2E_PORT ?? 3100);
const server = new URL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres");
server.pathname = "/core_platform_auth_e2e";
const mailFile = join(root, "tests/.tmp/auth-e2e-mail.jsonl");

// Tests read emails from the file the test app's consoleMailer writes.
process.env.CORE_PLATFORM_MAIL_FILE = mailFile;
process.env.AUTH_E2E_DATABASE_URL = server.toString();

const viewport = { width: 1920, height: 947 };
const app = "tests/auth-app";

/** Feature 013: multi-org unless the run asks for single-org; workers read it from the environment too. */
const orgMode = process.env.CORE_PLATFORM_ORG_MODE === "single" ? "single" : "multi";
process.env.CORE_PLATFORM_ORG_MODE = orgMode;

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure", viewport },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport }, grep: /@cross-browser/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport }, grep: /@cross-browser/ },
  ],
  webServer: [
    // Seals what the specs write with SQL, as the console expects (tests/support/sealed-sql.ts).
    { ...sealedSqlServer, cwd: root, reuseExistingServer: !process.env.CI, timeout: 60_000 },
    {
      command: [
        "mkdir -p tests/.tmp",
        "./node_modules/.bin/tsx --conditions=react-server tests/auth-e2e/prepare-db.ts",
        process.env.AUTH_E2E_DEV
          ? `./node_modules/.bin/next dev ${app} -p ${port}`
          : `./node_modules/.bin/next build ${app} && ./node_modules/.bin/next start ${app} -p ${port}`,
      ].join(" && "),
      cwd: root,
      url: `http://localhost:${port}/api/auth/ok`,
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        // Feature 013: these suites need several orgs; CORE_PLATFORM_ORG_MODE=single runs the single-org specs.
        CORE_PLATFORM_ORG_MODE: orgMode,
        DATABASE_URL: server.toString(),
        CORE_PLATFORM_MAIL_FILE: mailFile,
        CORE_PLATFORM_BASE_URL: `http://localhost:${port}`,
        CORE_PLATFORM_AUTH_SECRET: "auth-e2e-secret-that-is-at-least-32-characters",
        // The fixed test installation key; prepare-db.ts protects the database with it (docs/security.md).
        CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY,
        // GitHub only, so the tests can check that unconfigured providers aren't offered.
        CORE_PLATFORM_GITHUB_CLIENT_ID: "auth-e2e-github",
        // Feature 012: the test extension, with its test-signed certificate, in this production build.
        CORE_PLATFORM_TEST_EXTENSIONS: "1",
        CORE_PLATFORM_ALLOW_TEST_LICENSES: "1",
        CORE_PLATFORM_GITHUB_CLIENT_SECRET: "auth-e2e-github-secret",
        // Creating orgs from the console is on for these tests (005 FR-022a); tests/db/directory covers it off.
        ALLOW_ORG_CREATION: "1",
        // The simulated cloud provider in this production build, for the cloud account tests (006 research R16).
        CORE_PLATFORM_ALLOW_SIMULATED_CLOUD: "1",
        // Emails go to the mail file the tests read links from, in this production build.
        CORE_PLATFORM_ALLOW_CONSOLE_MAILER: "1",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
