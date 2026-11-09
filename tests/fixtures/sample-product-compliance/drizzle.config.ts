import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./schema.ts",
  out: "./migrations",
  schemaFilter: ["compliance"],
  migrations: { schema: "compliance", table: "__guard_migrations" },
});
