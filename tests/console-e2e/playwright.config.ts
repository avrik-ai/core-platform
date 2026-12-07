/**
 * `pnpm test:console-e2e`: the console shell, its gates and screens against the reference console and a real database
 * (feature 007, research R18). Set DATABASE_URL to a Postgres server whose user can create databases; the tests use
 * their own database on it. `CONSOLE=standalone` runs the standalone console (notes only) instead (SC-003).
 */
import { defineConfig, devices } from "@playwright/test";

import { TEST_MASTER_KEY } from "../fixtures/trust/test-key";
import { generateTestKeyPair } from "../support/license-signer";
import { sealedSqlServer } from "../support/run-sealed-sql";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const port = Number(process.env.CONSOLE_E2E_PORT ?? 3200);
/**
 * The identity providers the single sign-on specs use (tests/support/identity-providers). By address: in the Playwright
 * container, "localhost" listens on IPv6 only, and the console connects over IPv4.
 */
const oidc = `http://127.0.0.1:${Number(process.env.CONSOLE_E2E_OIDC_PORT ?? 3298)}`;
const saml = `http://127.0.0.1:${Number(process.env.CONSOLE_E2E_SAML_PORT ?? 3299)}`;
const server = new URL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres");
server.pathname = "/core_platform_console_e2e";
const mailFile = join(root, "tests/.tmp/console-e2e-mail.jsonl");
/** Where the specs publish the TXT records the console's domain verification reads. */
const dnsFile = join(root, "tests/.tmp/console-e2e-dns.json");
const app = process.env.CONSOLE === "standalone" ? "examples/standalone" : "examples/console";

/**
 * Feature 009 (research R15): a test license key pair, made in memory when the config loads. The web server gets the
 * public half; workers inherit the private half through the environment, which they load this config again with, so
 * they reuse it. Nothing is written to disk.
 */
const signer = process.env.CONSOLE_E2E_LICENSE_SIGNER
  ? (JSON.parse(process.env.CONSOLE_E2E_LICENSE_SIGNER) as { kid: string; x: string })
  : generateTestKeyPair().privateJwk;
process.env.CONSOLE_E2E_LICENSE_SIGNER = JSON.stringify(signer);
const licenseTestKeys = JSON.stringify({
  keys: [{ kty: "OKP", crv: "Ed25519", x: signer.x, kid: signer.kid, use: "sig", alg: "EdDSA" }],
});

process.env.CORE_PLATFORM_MAIL_FILE = mailFile;
process.env.CONSOLE_E2E_DATABASE_URL = server.toString();
process.env.CONSOLE_E2E_DNS_FILE = dnsFile;
process.env.CONSOLE_E2E_OIDC = oidc;
process.env.CONSOLE_E2E_SAML = saml;

/** One of the test identity providers, listening at `origin`. */
const identityProvider = (kind: "oidc" | "saml", origin: string, ready: string) => ({
  command: `node tests/support/identity-providers/${kind}.ts`,
  cwd: root,
  url: `${origin}${ready}`,
  reuseExistingServer: !process.env.CI,
  timeout: 60_000,
  env: { PORT: new URL(origin).port, HOST: "127.0.0.1", ISSUER: origin, PUBLIC_URL: origin },
});

const viewport = { width: 1920, height: 947 };

/** Feature 013: multi-org unless the run asks for single-org; workers read it from the environment too. */
const orgMode = process.env.CORE_PLATFORM_ORG_MODE === "single" ? "single" : "multi";
process.env.CORE_PLATFORM_ORG_MODE = orgMode;

export default defineConfig({
  testDir: ".",
  // Feature 013: a single-org run serves only the single-org specs; the others need the seed's several orgs.
  testMatch: orgMode === "single" ? "single-org.spec.ts" : "*.spec.ts",
  ...(orgMode === "single" ? {} : { testIgnore: "single-org.spec.ts" }),
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  timeout: 60_000,
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure", viewport },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport }, grep: /@cross-browser/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport }, grep: /@cross-browser/ },
  ],
  webServer: [
    // Seals what the specs write with SQL, as the console expects (tests/support/sealed-sql.ts).
    { ...sealedSqlServer, cwd: root, reuseExistingServer: !process.env.CI, timeout: 60_000 },
    identityProvider("oidc", oidc, "/.well-known/openid-configuration"),
    identityProvider("saml", saml, "/healthz"),
    {
      command: [
        "mkdir -p tests/.tmp",
        `rm -f ${dnsFile}`,
        "./node_modules/.bin/tsx --conditions=react-server tests/console-e2e/prepare-db.ts",
        process.env.CONSOLE_E2E_DEV
          ? `./node_modules/.bin/next dev ${app} -p ${port}`
          : `./node_modules/.bin/next build ${app} && ./node_modules/.bin/next start ${app} -p ${port}`,
      ].join(" && "),
      cwd: root,
      url: `http://localhost:${port}/api/auth/ok`,
      reuseExistingServer: !process.env.CI,
      timeout: 600_000,
      env: {
        // Feature 013: these suites need several orgs; CORE_PLATFORM_ORG_MODE=single runs the single-org specs.
        CORE_PLATFORM_ORG_MODE: orgMode,
        DATABASE_URL: server.toString(),
        CORE_PLATFORM_MAIL_FILE: mailFile,
        CORE_PLATFORM_BASE_URL: `http://localhost:${port}`,
        CORE_PLATFORM_AUTH_SECRET: "console-e2e-secret-that-is-at-least-32-characters",
        // The fixed test installation key; prepare-db.ts protects the database with it (docs/security.md).
        CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY,
        CORE_PLATFORM_SSO_TRUSTED_ORIGINS: `${oidc},${saml}`,
        CONSOLE_E2E_DNS_FILE: dnsFile,
        CORE_PLATFORM_ALLOW_SEED: "true",
        // The reference console's cloud accounts use the simulated provider (feature 006), which a production build needs this for.
        CORE_PLATFORM_ALLOW_SIMULATED_CLOUD: "1",
        // Emails go to the mail file the tests read links from, in this production build.
        CORE_PLATFORM_ALLOW_CONSOLE_MAILER: "1",
        // The test-only `testing` module (tasks.md T054): pages that fail and load slowly on purpose.
        CONSOLE_E2E: "1",
        // Feature 009: the test key pair's public half, accepted by the production build only with this flag.
        CORE_PLATFORM_LICENSE_TEST_KEYS: licenseTestKeys,
        CORE_PLATFORM_ALLOW_TEST_LICENSES: "1",
        ...(process.env.CONSOLE_E2E_TIMINGS ? { CONSOLE_E2E_TIMINGS: "1" } : {}),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
