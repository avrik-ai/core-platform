/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@avrik/core-platform"],
  experimental: { optimizePackageImports: ["@avrik/core-platform"] },
};

export default nextConfig;
