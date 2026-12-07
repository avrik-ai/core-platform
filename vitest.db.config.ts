/**
 * `pnpm test:db`: integration tests against real Postgres (constitution Principle IX). The global setup starts a
 * container, unless DATABASE_URL points at a server to use instead. POSTGRES_IMAGE picks the version.
 */
import { defineConfig } from "vitest/config";

import { TEST_MASTER_KEY } from "./tests/fixtures/trust/test-key.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Timing tests measure latency targets (004 SC-003), so they run alone with `pnpm test:perf`: sharing the CPU with
 * every other test file in parallel would measure the contention, not the code.
 */
const PERFORMANCE = [
  "tests/db/authz/performance.test.ts",
  "tests/db/directory/performance.test.ts",
  "tests/db/cloud/performance.test.ts",
  "tests/db/audit/performance.test.ts",
  "tests/db/identity/performance.test.ts",
];
const performanceRun = process.env.CORE_PLATFORM_PERFORMANCE === "1";

export default defineConfig({
  resolve: {
    alias: {
      "@avrik-ai/core-platform/db": fileURLToPath(new URL("./src/db/index.ts", import.meta.url)),
      "@avrik-ai/core-platform/server": fileURLToPath(new URL("./src/server/index.ts", import.meta.url)),
      // `./server` modules import "server-only", which throws outside React Server Components. Tests run on the server.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Feature 013: most suites need several orgs, so they run multi-org; single-org tests choose it explicitly.
    env: {
      CORE_PLATFORM_ORG_MODE: "multi",
      CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY,
      CORE_PLATFORM_STATE_DIR: join(tmpdir(), `core-platform-test-state-${process.pid}`),
    },
    include: performanceRun ? PERFORMANCE : ["tests/db/**/*.test.ts"],
    exclude: performanceRun ? [] : PERFORMANCE,
    globalSetup: ["./tests/db/global-setup.ts"],
    // The timing files one at a time too, or they measure each other.
    fileParallelism: !performanceRun,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
