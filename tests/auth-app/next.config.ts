import type { NextConfig } from "next";

import { fileURLToPath } from "node:url";

/** The authentication test app (research R17). It imports the package's source from the repository root. */
const nextConfig: NextConfig = {
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
  // The repository's AGENTS.md covers this app.
  agentRules: false,
};

export default nextConfig;
