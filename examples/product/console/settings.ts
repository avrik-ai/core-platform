/**
 * The console's settings, from the environment. Development (`pnpm dev`) falls back to the composed database on
 * localhost, so nothing has to be set. A production server refuses to start without them; `next build` gets
 * placeholders from the Dockerfile, which are never used to serve.
 */
const DEVELOPMENT = {
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/product",
  CORE_PLATFORM_BASE_URL: "http://localhost:3000",
  CORE_PLATFORM_AUTH_SECRET: "example-product-development-secret-only",
} as const;

export function setting(name: keyof typeof DEVELOPMENT): string {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV !== "production") return DEVELOPMENT[name];
  throw new Error(`Set ${name}: it has no default in production.`);
}
