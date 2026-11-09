import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./schema.ts",
  out: "./migrations",
  schemaFilter: ["insights"],
  migrations: { schema: "insights", table: "__insights_migrations" },
});
