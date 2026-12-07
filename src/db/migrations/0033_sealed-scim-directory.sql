-- SCIM's copy of each identity provider's directory comes under seal (docs/security.md, section 1). Its records join
-- the seal once, as they are, the first time a console or `core-platform trust upgrade` runs on this version.
-- additive: replaced just below by a check that accepts every key it accepted before, plus keyed tables' keys
ALTER TABLE "core_platform"."authz_versions" DROP CONSTRAINT "authz_versions_key_valid";--> statement-breakpoint
-- additive: the record of sealed tables now also holds the platform's own that joined the seal later
ALTER TABLE "core_platform"."sealed_extension_tables" DROP CONSTRAINT "sealed_extension_tables_not_platform";--> statement-breakpoint
ALTER TABLE "core_platform"."scim_group_members" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_groups" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_identity_tombstones" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_subjects" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_users" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."team_scim_links" ADD COLUMN "seal" text;--> statement-breakpoint
-- additive: accepts every key the previous check did, plus <prefix>:<value> for keyed tables
ALTER TABLE "core_platform"."authz_versions" ADD CONSTRAINT "authz_versions_key_valid" CHECK ("core_platform"."authz_versions"."key" in ('builtins', 'install') or "core_platform"."authz_versions"."key" ~ '^org:[0-9a-f-]{36}$' or "core_platform"."authz_versions"."key" ~ '^cred:[0-9a-f]{2}$' or "core_platform"."authz_versions"."key" ~ '^[a-z][a-z0-9-]{1,30}:[A-Za-z0-9_-]{1,64}$');--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_users"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_users"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."connection_id", OLD."provisioning_domain_id", OLD."user_id", OLD."connection_user_key", OLD."user_name", OLD."user_name_key", OLD."primary_email", OLD."work_email_value_index", OLD."email_value_index", OLD."display_name", OLD."formatted_name", OLD."given_name", OLD."family_name", OLD."serialized_emails", OLD."serialized_attributes", OLD."external_id", OLD."external_id_key", OLD."active", OLD."order_key", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."connection_id", NEW."provisioning_domain_id", NEW."user_id", NEW."connection_user_key", NEW."user_name", NEW."user_name_key", NEW."primary_email", NEW."work_email_value_index", NEW."email_value_index", NEW."display_name", NEW."formatted_name", NEW."given_name", NEW."family_name", NEW."serialized_emails", NEW."serialized_attributes", NEW."external_id", NEW."external_id_key", NEW."active", NEW."order_key", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_groups"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_groups"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."connection_id", OLD."provisioning_domain_id", OLD."display_name", OLD."display_name_key", OLD."external_id", OLD."external_id_key", OLD."order_key", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."connection_id", NEW."provisioning_domain_id", NEW."display_name", NEW."display_name_key", NEW."external_id", NEW."external_id_key", NEW."order_key", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_group_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_group_members"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."connection_id", OLD."group_id", OLD."scim_user_id", OLD."membership_key", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."connection_id", NEW."group_id", NEW."scim_user_id", NEW."membership_key", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."team_scim_links"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('team_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."team_scim_links"
  FOR EACH ROW WHEN (ROW(OLD."team_id", OLD."org_id", OLD."scim_token_id", OLD."scim_group_id") IS DISTINCT FROM ROW(NEW."team_id", NEW."org_id", NEW."scim_token_id", NEW."scim_group_id"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('team_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_subjects"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_subjects"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."user_id", OLD."profile_source_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."user_id", NEW."profile_source_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_identity_tombstones"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_identity_tombstones"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."connection_id", OLD."provisioning_domain_id", OLD."external_id", OLD."external_id_key", OLD."user_id", OLD."profile", OLD."deleted_at") IS DISTINCT FROM ROW(NEW."id", NEW."connection_id", NEW."provisioning_domain_id", NEW."external_id", NEW."external_id_key", NEW."user_id", NEW."profile", NEW."deleted_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
