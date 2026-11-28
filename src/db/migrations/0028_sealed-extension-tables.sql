CREATE TABLE "core_platform"."sealed_extension_tables" (
	"name" text PRIMARY KEY NOT NULL,
	"schema" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seal" text,
	CONSTRAINT "sealed_extension_tables_name_length" CHECK (char_length("core_platform"."sealed_extension_tables"."name") between 1 and 63),
	CONSTRAINT "sealed_extension_tables_schema_length" CHECK (char_length("core_platform"."sealed_extension_tables"."schema") between 1 and 63),
	CONSTRAINT "sealed_extension_tables_not_platform" CHECK ("core_platform"."sealed_extension_tables"."schema" <> 'core_platform')
);
--> statement-breakpoint
-- The record of sealed extension tables is sealed like the platform's other access records (docs/security.md).
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."sealed_extension_tables"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('name');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."sealed_extension_tables"
  FOR EACH ROW WHEN (ROW(OLD."name", OLD."schema", OLD."definition", OLD."created_at") IS DISTINCT FROM ROW(NEW."name", NEW."schema", NEW."definition", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('name');
--> statement-breakpoint
