import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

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
      "@avrik-ai/core-platform/db": src("db/index.ts"),
      // `./server` modules import "server-only", which throws outside React Server Components. Tests run on the server.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    // Feature 013: the console tests were written for multi-org; single-org tests choose it explicitly.
    env: { CORE_PLATFORM_ORG_MODE: "multi" },
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/unit/**/*.test.{ts,tsx}"],
  },
});
