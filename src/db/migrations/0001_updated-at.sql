-- Keeps updated_at current on every mutable platform table (data-model.md, "Shared conventions").
-- drizzle-kit doesn't track triggers, so tests/db/updated-at.test.ts checks that each one exists.
CREATE OR REPLACE FUNCTION "core_platform"."set_updated_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "users_set_updated_at" BEFORE UPDATE ON "core_platform"."users" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "orgs_set_updated_at" BEFORE UPDATE ON "core_platform"."orgs" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "org_members_set_updated_at" BEFORE UPDATE ON "core_platform"."org_members" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "teams_set_updated_at" BEFORE UPDATE ON "core_platform"."teams" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "apps_set_updated_at" BEFORE UPDATE ON "core_platform"."apps" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "entitlements_set_updated_at" BEFORE UPDATE ON "core_platform"."entitlements" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "cloud_accounts_set_updated_at" BEFORE UPDATE ON "core_platform"."cloud_accounts" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "roles_set_updated_at" BEFORE UPDATE ON "core_platform"."roles" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "policies_set_updated_at" BEFORE UPDATE ON "core_platform"."policies" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "service_accounts_set_updated_at" BEFORE UPDATE ON "core_platform"."service_accounts" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "api_keys_set_updated_at" BEFORE UPDATE ON "core_platform"."api_keys" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "module_registry_set_updated_at" BEFORE UPDATE ON "core_platform"."module_registry" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
