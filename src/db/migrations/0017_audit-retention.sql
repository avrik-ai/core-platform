-- Feature 008's rules that constraints can't express (specs/008-api-keys-audit-packaging/data-model.md).
-- tests/db/integrity/keys-audit.test.ts covers each one.

-- A rotated key names its replacement before the replacement is inserted, so this foreign key is checked at commit
-- (research R4).
-- additive: applies only to the new replaced_by_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_replaced_by_fk" FOREIGN KEY ("replaced_by_id")
  REFERENCES "core_platform"."api_keys"("id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- The App a service account belongs to is fixed when it's created (FR-001a).
CREATE OR REPLACE FUNCTION "core_platform"."keep_service_account_app"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.app_id IS DISTINCT FROM OLD.app_id THEN
    RAISE EXCEPTION 'A service account''s App can''t change'
      USING ERRCODE = 'check_violation', TABLE = 'service_accounts';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "service_accounts_app_fixed" BEFORE UPDATE OF "app_id" ON "core_platform"."service_accounts"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."keep_service_account_app"();
--> statement-breakpoint

-- An App's service account gets keys and role assignments only in that App, whoever writes them (FR-001a).
CREATE OR REPLACE FUNCTION "core_platform"."check_service_account_app"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_app uuid;
BEGIN
  IF NEW.service_account_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT app_id INTO owner_app FROM "core_platform"."service_accounts" WHERE id = NEW.service_account_id;
  IF owner_app IS NOT NULL AND NEW.app_id IS DISTINCT FROM owner_app THEN
    RAISE EXCEPTION 'This service account belongs to one App, so its keys and roles must be in that App'
      USING ERRCODE = 'check_violation', TABLE = TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "api_keys_app_owner" BEFORE INSERT ON "core_platform"."api_keys"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_service_account_app"();
--> statement-breakpoint
CREATE TRIGGER "role_assignments_app_owner" BEFORE INSERT OR UPDATE ON "core_platform"."role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_service_account_app"();
--> statement-breakpoint

CREATE TRIGGER "installation_settings_set_updated_at" BEFORE UPDATE ON "core_platform"."installation_settings"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
INSERT INTO "core_platform"."installation_settings" ("id") VALUES (true) ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- Filters on a resource or a decision also match list-page records through their items (research R10).
CREATE INDEX IF NOT EXISTS "audit_log_items_gin" ON "core_platform"."audit_log"
  USING gin (("details" -> 'items') jsonb_path_ops) WHERE "details" ? 'items';
--> statement-breakpoint

-- Audit records stay append-only (feature 002, FR-014). The one exception is the retention process (FR-022a): it sets
-- core_platform.audit_retention for its transaction, and even then only records older than a year can be removed, so
-- recent history can't be erased by any path (research R11). Updates and truncation are always refused.
CREATE OR REPLACE FUNCTION "core_platform"."reject_audit_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND current_setting('core_platform.audit_retention', true) = 'on'
    AND OLD.at < now() - interval '365 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit records are append-only: % isn''t allowed', TG_OP
    USING ERRCODE = 'restrict_violation', TABLE = 'audit_log';
END;
$$;
