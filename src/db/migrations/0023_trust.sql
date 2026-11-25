CREATE TABLE "core_platform"."trust_keys" (
	"version" integer PRIMARY KEY NOT NULL,
	"check_value" text NOT NULL,
	"root_public" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core_platform"."trust_meta" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"protected_at" timestamp with time zone,
	"upgrade_progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"password_deadline" timestamp with time zone,
	CONSTRAINT "trust_meta_one_row" CHECK ("core_platform"."trust_meta"."id")
);
--> statement-breakpoint
-- additive: replaced just below by a check that accepts every key it accepted before, plus two new kinds
ALTER TABLE "core_platform"."authz_versions" DROP CONSTRAINT "authz_versions_key_valid";--> statement-breakpoint
ALTER TABLE "core_platform"."accounts" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."apps" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."authz_versions" ADD COLUMN "seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."authz_versions" ADD COLUMN "digest" text;--> statement-breakpoint
ALTER TABLE "core_platform"."authz_versions" ADD COLUMN "statement" text;--> statement-breakpoint
ALTER TABLE "core_platform"."backend_credentials" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_account_apps" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_connections" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."entitlements" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."installation" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."installation_settings" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."jwks" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."licenses" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."module_seats" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."permission_set_versions" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."permission_sets" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."policies" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."role_permission_sets" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."roles" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."service_accounts" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."sign_in_requirements" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."team_members" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."teams" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "seal" text;--> statement-breakpoint
ALTER TABLE "core_platform"."verifications" ADD COLUMN "seal" text;--> statement-breakpoint
-- additive: accepts every key the previous check did, plus install and cred:<2 hex>
ALTER TABLE "core_platform"."authz_versions" ADD CONSTRAINT "authz_versions_key_valid" CHECK ("core_platform"."authz_versions"."key" in ('builtins', 'install') or "core_platform"."authz_versions"."key" ~ '^org:[0-9a-f-]{36}$' or "core_platform"."authz_versions"."key" ~ '^cred:[0-9a-f]{2}$');--> statement-breakpoint
-- The hand-written part: the protection's one row, then the trigger that records what each platform transaction
-- changes in a sealed table (src/server/trust/triggers.ts generates this part, and a test checks they match).
INSERT INTO "core_platform"."trust_meta" (id) VALUES (true);--> statement-breakpoint
-- Once protected, an installation stays protected: the record of it can't be cleared or removed, and recorded key
-- versions can't be removed or changed. Someone who turns this off still can't make the platform seal what they
-- changed (src/server/trust/protection.ts, upgrade.ts).
CREATE OR REPLACE FUNCTION "core_platform"."trust_keep"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'trust_meta' THEN
    IF OLD.protected_at IS NOT NULL AND (TG_OP = 'DELETE' OR NEW.protected_at IS DISTINCT FROM OLD.protected_at) THEN
      RAISE EXCEPTION 'core_platform.trust_meta: an installation stays protected' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF TG_OP = 'DELETE' OR NEW.version <> OLD.version OR NEW.check_value <> OLD.check_value THEN
    RAISE EXCEPTION 'core_platform.trust_keys: a recorded key version stays as it is' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "trust_keep" BEFORE UPDATE OR DELETE ON "core_platform"."trust_meta"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_keep"();--> statement-breakpoint
CREATE TRIGGER "trust_keep" BEFORE UPDATE OR DELETE ON "core_platform"."trust_keys"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_keep"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."trust_touch"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('core_platform.trust', true), '') <> 'on' THEN
    IF coalesce(current_setting('core_platform.trust_bypass', true), '') = 'on' THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM "core_platform"."trust_meta" WHERE protected_at IS NOT NULL) THEN
      RAISE EXCEPTION 'core_platform.% is sealed: change it through core-platform, not with SQL', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NULL;
  END IF;
  INSERT INTO pg_temp.trust_touched (tbl, pk, old)
    SELECT TG_TABLE_NAME,
      (SELECT jsonb_agg(to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) -> k ORDER BY n)
         FROM unnest(TG_ARGV) WITH ORDINALITY AS a(k, n)),
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END
    ON CONFLICT (tbl, pk) DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."roles"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."roles"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."name", OLD."scope", OLD."template_id", OLD."module_id", OLD."builtin_key", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."name", NEW."scope", NEW."template_id", NEW."module_id", NEW."builtin_key", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."permission_sets"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."kind", OLD."name", OLD."module_id", OLD."builtin_key", OLD."current_version", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."kind", NEW."name", NEW."module_id", NEW."builtin_key", NEW."current_version", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."permission_set_versions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."permission_set_versions"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."permission_set_id", OLD."org_id", OLD."version", OLD."rules", OLD."guardrail", OLD."summary", OLD."rolled_back_from", OLD."author_type", OLD."author_id", OLD."author_label", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."permission_set_id", NEW."org_id", NEW."version", NEW."rules", NEW."guardrail", NEW."summary", NEW."rolled_back_from", NEW."author_type", NEW."author_id", NEW."author_label", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."role_permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('role_id', 'permission_set_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."role_permission_sets"
  FOR EACH ROW WHEN (ROW(OLD."role_id", OLD."permission_set_id", OLD."org_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."role_id", NEW."permission_set_id", NEW."org_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('role_id', 'permission_set_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."policies"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."policies"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."kind", OLD."cedar_text", OLD."permission_set_version_id", OLD."rule_index", OLD."system_key", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."kind", NEW."cedar_text", NEW."permission_set_version_id", NEW."rule_index", NEW."system_key", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."role_assignments"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."role_id", OLD."principal_type", OLD."user_id", OLD."team_id", OLD."service_account_id", OLD."app_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."role_id", NEW."principal_type", NEW."user_id", NEW."team_id", NEW."service_account_id", NEW."app_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."service_accounts"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."service_accounts"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."name", OLD."status", OLD."app_id", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."name", NEW."status", NEW."app_id", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."api_keys"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."api_keys"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."service_account_id", OLD."user_id", OLD."app_id", OLD."name", OLD."key_prefix", OLD."key_hash", OLD."expires_at", OLD."revoked_at", OLD."created_with_sso", OLD."replaced_by_id", OLD."created_by_type", OLD."created_by_id", OLD."created_by_label", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."service_account_id", NEW."user_id", NEW."app_id", NEW."name", NEW."key_prefix", NEW."key_hash", NEW."expires_at", NEW."revoked_at", NEW."created_with_sso", NEW."replaced_by_id", NEW."created_by_type", NEW."created_by_id", NEW."created_by_label", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."orgs"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."orgs"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."name", OLD."slug", OLD."edition", OLD."timezone", OLD."locale", OLD."created_by", OLD."removed_by", OLD."restorable_until", OLD."cloud_default_region", OLD."cloud_template_modules", OLD."accent_color", OLD."audit_retention_days", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."name", NEW."slug", NEW."edition", NEW."timezone", NEW."locale", NEW."created_by", NEW."removed_by", NEW."restorable_until", NEW."cloud_default_region", NEW."cloud_template_modules", NEW."accent_color", NEW."audit_retention_days", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."org_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."org_members"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."user_id", OLD."status", OLD."last_sso_at", OLD."managed_by", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."user_id", NEW."status", NEW."last_sso_at", NEW."managed_by", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."teams"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."teams"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."name", OLD."managed_by", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."name", NEW."managed_by", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."team_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."team_members"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."team_id", OLD."org_id", OLD."user_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."team_id", NEW."org_id", NEW."user_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."apps"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."apps"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."name", OLD."slug", OLD."enabled_modules", OLD."module_config", OLD."modules_enabled_at", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."name", NEW."slug", NEW."enabled_modules", NEW."module_config", NEW."modules_enabled_at", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."invitations"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."invitations"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."email", OLD."email_key", OLD."invited_by", OLD."source_app_id", OLD."roles", OLD."message", OLD."token_hash", OLD."expires_at", OLD."accepted_at", OLD."accepted_by", OLD."skipped_roles", OLD."revoked_at", OLD."revoked_by", OLD."replaced_at", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."email", NEW."email_key", NEW."invited_by", NEW."source_app_id", NEW."roles", NEW."message", NEW."token_hash", NEW."expires_at", NEW."accepted_at", NEW."accepted_by", NEW."skipped_roles", NEW."revoked_at", NEW."revoked_by", NEW."replaced_at", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."sign_in_requirements"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."sign_in_requirements"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."domain", OLD."provider", OLD."set_by", OLD."set_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."domain", NEW."provider", NEW."set_by", NEW."set_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."entitlements"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."entitlements"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."module_id", OLD."limits", OLD."expires_at", OLD."grace_days", OLD."read_only_days", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."module_id", NEW."limits", NEW."expires_at", NEW."grace_days", NEW."read_only_days", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."licenses"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."licenses"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."key", OLD."license_id", OLD."customer", OLD."edition", OLD."starts_at", OLD."ends_at", OLD."claims", OLD."added_by", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."key", NEW."license_id", NEW."customer", NEW."edition", NEW."starts_at", NEW."ends_at", NEW."claims", NEW."added_by", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."module_seats"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('org_id', 'module_id', 'user_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."module_seats"
  FOR EACH ROW WHEN (ROW(OLD."org_id", OLD."module_id", OLD."user_id", OLD."assigned_at", OLD."assigned_by") IS DISTINCT FROM ROW(NEW."org_id", NEW."module_id", NEW."user_id", NEW."assigned_at", NEW."assigned_by"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('org_id', 'module_id', 'user_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."installation"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."installation"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."singleton", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."singleton", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."installation_settings"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."installation_settings"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."audit_retention_days", OLD."org_mode", OLD."org_mode_recorded_at") IS DISTINCT FROM ROW(NEW."id", NEW."audit_retention_days", NEW."org_mode", NEW."org_mode_recorded_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."cloud_accounts"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."cloud_accounts"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."app_id", OLD."provider", OLD."external_id", OLD."name", OLD."credential_ref", OLD."status", OLD."scope", OLD."default_region", OLD."allowed_regions", OLD."connected_by", OLD."connected_at", OLD."simulated", OLD."disconnected_at", OLD."disconnected_by", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."app_id", NEW."provider", NEW."external_id", NEW."name", NEW."credential_ref", NEW."status", NEW."scope", NEW."default_region", NEW."allowed_regions", NEW."connected_by", NEW."connected_at", NEW."simulated", NEW."disconnected_at", NEW."disconnected_by", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."cloud_account_apps"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('account_id', 'app_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."cloud_account_apps"
  FOR EACH ROW WHEN (ROW(OLD."account_id", OLD."app_id", OLD."org_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."account_id", NEW."app_id", NEW."org_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('account_id', 'app_id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."cloud_connections"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."cloud_connections"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."account_id", OLD."provider", OLD."name", OLD."expected_external_id", OLD."scope", OLD."app_ids", OLD."default_region", OLD."allowed_regions", OLD."role_external_id", OLD."template_modules", OLD."role_ref", OLD."status", OLD."expires_at", OLD."created_by", OLD."completed_at", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."account_id", NEW."provider", NEW."name", NEW."expected_external_id", NEW."scope", NEW."app_ids", NEW."default_region", NEW."allowed_regions", NEW."role_external_id", NEW."template_modules", NEW."role_ref", NEW."status", NEW."expires_at", NEW."created_by", NEW."completed_at", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."users"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."users"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."email", OLD."name", OLD."status", OLD."timezone", OLD."locale", OLD."preferences", OLD."email_verified", OLD."image", OLD."created_at", OLD."removed_at") IS DISTINCT FROM ROW(NEW."id", NEW."email", NEW."name", NEW."status", NEW."timezone", NEW."locale", NEW."preferences", NEW."email_verified", NEW."image", NEW."created_at", NEW."removed_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."accounts"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."accounts"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."user_id", OLD."account_id", OLD."provider_id", OLD."access_token", OLD."refresh_token", OLD."id_token", OLD."access_token_expires_at", OLD."refresh_token_expires_at", OLD."scope", OLD."password", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."user_id", NEW."account_id", NEW."provider_id", NEW."access_token", NEW."refresh_token", NEW."id_token", NEW."access_token_expires_at", NEW."refresh_token_expires_at", NEW."scope", NEW."password", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."verifications"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."verifications"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."identifier", OLD."value", OLD."expires_at", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."identifier", NEW."value", NEW."expires_at", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."jwks"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."jwks"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."public_key", OLD."private_key", OLD."alg", OLD."crv", OLD."created_at", OLD."expires_at") IS DISTINCT FROM ROW(NEW."id", NEW."public_key", NEW."private_key", NEW."alg", NEW."crv", NEW."created_at", NEW."expires_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."backend_credentials"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."backend_credentials"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."name", OLD."key_prefix", OLD."key_hash", OLD."created_at", OLD."revoked_at") IS DISTINCT FROM ROW(NEW."id", NEW."name", NEW."key_prefix", NEW."key_hash", NEW."created_at", NEW."revoked_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
-- locks: users, accounts and api_keys are small next to the tables a product adds; see docs/database.md to build these first
CREATE INDEX IF NOT EXISTS "users_trust_group_idx" ON "core_platform"."users" (right(id::text, 2));--> statement-breakpoint
-- locks: users, accounts and api_keys are small next to the tables a product adds; see docs/database.md to build these first
CREATE INDEX IF NOT EXISTS "accounts_trust_group_idx" ON "core_platform"."accounts" (right(user_id::text, 2));--> statement-breakpoint
-- locks: users, accounts and api_keys are small next to the tables a product adds; see docs/database.md to build these first
CREATE INDEX IF NOT EXISTS "api_keys_trust_group_idx" ON "core_platform"."api_keys" (right(user_id::text, 2)) WHERE org_id IS NULL;--> statement-breakpoint
-- Append-only and built-in rows still take their seal, which changes no other column.
CREATE OR REPLACE FUNCTION "core_platform"."only_seal_changed"(old_row jsonb, new_row jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$
  SELECT (old_row - 'seal' - 'updated_at') = (new_row - 'seal' - 'updated_at')
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."protect_builtin"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "core_platform"."only_seal_changed"(to_jsonb(OLD), to_jsonb(NEW)) THEN
    RETURN NEW;
  END IF;
  IF OLD.org_id IS NULL AND coalesce(current_setting('core_platform.builtin_sync', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Built-in % can''t be changed', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', TABLE = TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."reject_version_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "core_platform"."only_seal_changed"(to_jsonb(OLD), to_jsonb(NEW)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Permission set versions can''t be changed or deleted; save a new version instead'
    USING ERRCODE = 'check_violation', TABLE = 'permission_set_versions';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."reject_generated_policy_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "core_platform"."only_seal_changed"(to_jsonb(OLD), to_jsonb(NEW)) THEN
    RETURN NEW;
  END IF;
  IF OLD.permission_set_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'Generated policies can''t be changed or deleted'
      USING ERRCODE = 'check_violation', TABLE = 'policies';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."installation_unchangeable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "core_platform"."only_seal_changed"(to_jsonb(OLD), to_jsonb(NEW)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The installation row can''t be changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;
