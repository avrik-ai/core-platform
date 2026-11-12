/**
 * The reference console's settings, from the environment. Development (`pnpm console`) falls back to the local
 * database, so nothing has to be set. A production server, such as the published image, refuses to start without them,
 * so it never signs cookies with a secret anyone can read here; `next build` gets placeholders from the Dockerfile,
 * which are never used to serve.
 */
const DEVELOPMENT = {
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/core_platform",
  CORE_PLATFORM_BASE_URL: "http://localhost:3200",
  CORE_PLATFORM_AUTH_SECRET: "reference-console-secret-at-least-32-bytes",
} as const;

export function setting(name: keyof typeof DEVELOPMENT): string {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV !== "production") return DEVELOPMENT[name];
  throw new Error(`Set ${name}: it has no default in production.`);
}
