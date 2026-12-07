import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { TEST_MASTER_KEY } from "./tests/fixtures/trust/test-key.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@avrik-ai/core-platform/ui": src("ui/index.ts"),
      "@avrik-ai/core-platform/platform": src("platform/index.ts"),
      "@avrik-ai/core-platform/server": src("server/index.ts"),
      "@avrik-ai/core-platform/extensions": src("extensions/index.ts"),
      "@avrik-ai/core-platform/identity": src("identity/index.ts"),
      "@avrik-ai/core-platform/db": src("db/index.ts"),
      // `./server` modules import "server-only", which throws outside React Server Components. Tests run on the server.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    // Feature 013: the console tests were written for multi-org; single-org tests choose it explicitly.
    env: {
      CORE_PLATFORM_ORG_MODE: "multi",
      CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY,
      CORE_PLATFORM_STATE_DIR: join(tmpdir(), `core-platform-test-state-${process.pid}`),
    },
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/unit/**/*.test.{ts,tsx}"],
  },
});
