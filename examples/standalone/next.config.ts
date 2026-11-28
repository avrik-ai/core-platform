import type { NextConfig } from "next";

import { fileURLToPath } from "node:url";

/**
 * The reference console (feature 007, research R16).
 * (This copy serves examples/standalone.) It imports the package's source from the repository root, so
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
};

export default nextConfig;
