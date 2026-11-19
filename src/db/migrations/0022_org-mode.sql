ALTER TABLE "core_platform"."installation_settings" ADD COLUMN "org_mode" text;--> statement-breakpoint
ALTER TABLE "core_platform"."installation_settings" ADD COLUMN "org_mode_recorded_at" timestamp with time zone;--> statement-breakpoint
-- additive: limits only org_mode, added just above and null in every existing row
ALTER TABLE "core_platform"."installation_settings" ADD CONSTRAINT "installation_settings_org_mode_allowed" CHECK ("core_platform"."installation_settings"."org_mode" is null or "core_platform"."installation_settings"."org_mode" in ('single', 'multi'));