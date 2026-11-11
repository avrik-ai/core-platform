ALTER TABLE "core_platform"."orgs" ADD COLUMN "accent_color" text;--> statement-breakpoint
-- additive: applies only to the new accent_color column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_accent_color_valid" CHECK ("core_platform"."orgs"."accent_color" is null or "core_platform"."orgs"."accent_color" ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
-- Feature 007 (research R8): the entitlement gate reads entitlements from the org's cached authorization snapshot, so
-- a change to an org's entitlements must reload it. An expiry passing needs no bump: the loader compares it with the clock.
CREATE TRIGGER "entitlements_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."entitlements"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
