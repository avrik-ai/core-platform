/** drizzle-kit settings for the notes module's own schema (docs/database.md, "A product's own schema"). */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./modules/notes/db/schema.ts",
  out: "./modules/notes/migrations",
  schemaFilter: ["notes"],
  migrations: { schema: "notes", table: "__notes_migrations" },
});
