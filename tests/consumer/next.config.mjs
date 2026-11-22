/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@avrik-ai/core-platform"],
  // Required for authorization: cedar-wasm must load its .wasm file unbundled (docs/authz.md).
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
  experimental: { optimizePackageImports: ["@avrik-ai/core-platform"] },
};

export default nextConfig;
