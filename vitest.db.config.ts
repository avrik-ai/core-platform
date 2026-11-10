/**
 * `pnpm test:db`: integration tests against real Postgres (constitution Principle IX). The global setup starts a
 * container, unless DATABASE_URL points at a server to use instead. POSTGRES_IMAGE picks the version.
 */
import { defineConfig } from "vitest/config";

import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@avrik/core-platform/db": fileURLToPath(new URL("./src/db/index.ts", import.meta.url)),
      "@avrik/core-platform/server": fileURLToPath(new URL("./src/server/index.ts", import.meta.url)),
      // `./server` modules import "server-only", which throws outside React Server Components. Tests run on the server.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/db/**/*.test.ts"],
    globalSetup: ["./tests/db/global-setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
