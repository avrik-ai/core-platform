-- additive: replaced below by a check that also allows 'module_event'; every existing row still satisfies it
ALTER TABLE "core_platform"."audit_log" DROP CONSTRAINT "audit_log_kind_allowed";--> statement-breakpoint
-- additive: replaced below by a check that also allows 'module_event' records with no decision
ALTER TABLE "core_platform"."audit_log" DROP CONSTRAINT "audit_log_decision_matches_kind";--> statement-breakpoint
ALTER TABLE "core_platform"."audit_log" ADD COLUMN IF NOT EXISTS "module" text;--> statement-breakpoint
-- Module events and their filter (feature 011, research R3). Only module events have a module, so this partial
-- index starts empty, but building it still reads the whole table; docs/database.md says how large installs build it
-- first, without blocking writes. The migration then skips it.
-- locks: reads audit_log once to find no rows; large installs build it concurrently first (docs/database.md)
CREATE INDEX IF NOT EXISTS "audit_log_org_module_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","module","at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "core_platform"."audit_log"."module" is not null;--> statement-breakpoint
-- additive: every existing row has another kind and no module, so it satisfies the check
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_module_matches_kind" CHECK (("core_platform"."audit_log"."kind" = 'module_event') = ("core_platform"."audit_log"."module" is not null));--> statement-breakpoint
-- additive: applies only to the new module column, which is NULL in every existing row
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_module_length" CHECK ("core_platform"."audit_log"."module" is null or (char_length("core_platform"."audit_log"."module") between 1 and 63));--> statement-breakpoint
-- additive: applies only to the new module column, which is NULL in every existing row
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_module_valid" CHECK ("core_platform"."audit_log"."module" ~ '^[a-z][a-z0-9-]{0,62}$');--> statement-breakpoint
-- additive: widens the allowed values
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_kind_allowed" CHECK ("core_platform"."audit_log"."kind" in ('authorization', 'admin_change', 'authentication', 'module_event'));--> statement-breakpoint
-- additive: widens the allowed values
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_decision_matches_kind" CHECK (("core_platform"."audit_log"."kind" = 'authorization' and "core_platform"."audit_log"."decision" is not null) or ("core_platform"."audit_log"."kind" in ('admin_change', 'authentication', 'module_event') and "core_platform"."audit_log"."decision" is null));
