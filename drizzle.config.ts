/**
 * drizzle-kit settings for the platform's own migrations. Only this repository generates migrations for
 * `core_platform` (constitution Principle IV). Column names are declared explicitly in snake_case, so there is no
 * `casing` option (research R4 in specs/002-database-schema-migrations/research.md).
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  schemaFilter: ["core_platform"],
});
