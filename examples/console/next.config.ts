import type { NextConfig } from "next";

import { fileURLToPath } from "node:url";

/**
 * The reference console (feature 007, research R16). It imports the package's source from the repository root, so
 * `transpilePackages` isn't needed here; a product installing the package from npm adds
 * `transpilePackages: ["@avrik-ai/core-platform"]` (contracts/console.md).
 */
const nextConfig: NextConfig = {
  // No reason to tell clients what serves the console.
  poweredByHeader: false,
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
  // The repository's AGENTS.md covers this app.
  agentRules: false,
  // cedar-wasm loads its .wasm file from beside its own code, so it must not be bundled (004 research R2).
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
  // The published image runs the standalone server, with only the files it traces (feature 008, research R16).
  ...(process.env.CORE_PLATFORM_STANDALONE === "1" ? { output: "standalone" as const } : {}),
};

export default nextConfig;
