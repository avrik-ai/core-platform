/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@avrik/core-platform"],
  // Required for authorization: cedar-wasm must load its .wasm file unbundled (docs/authz.md).
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
  experimental: { optimizePackageImports: ["@avrik/core-platform"] },
};

export default nextConfig;
