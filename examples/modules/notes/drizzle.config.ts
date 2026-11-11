/** drizzle-kit settings for the notes module's own schema (docs/database.md, "A product's own schema"). */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./examples/modules/notes/db/schema.ts",
  out: "./examples/modules/notes/migrations",
  schemaFilter: ["notes"],
  migrations: { schema: "notes", table: "__notes_migrations" },
});
