import type { NextConfig } from "next";

import { fileURLToPath } from "node:url";

/** The authentication test app (research R17). It imports the package's source from the repository root. */
const nextConfig: NextConfig = {
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
  // The repository's AGENTS.md covers this app.
  agentRules: false,
  // cedar-wasm loads its .wasm file from beside its own code, so it must not be bundled (004 research R2).
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
};

export default nextConfig;
