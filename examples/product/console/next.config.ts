import type { NextConfig } from "next";

import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  // No reason to tell clients what serves the console.
  poweredByHeader: false,
  // The package ships TypeScript source (docs/console.md).
  transpilePackages: ["@avrik-ai/core-platform"],
  // cedar-wasm loads its .wasm file from beside its own code, so it must not be bundled (docs/authz.md).
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
  experimental: { optimizePackageImports: ["@avrik-ai/core-platform"] },
  // This folder is its own project, even inside a checkout of core-platform.
  turbopack: { root: here },
  outputFileTracingRoot: here,
};

export default nextConfig;
