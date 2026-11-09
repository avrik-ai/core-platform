-- What removing a record does (research R9). Records are marked with removed_at, never deleted.
-- tests/db/removal.test.ts covers each trigger.

-- Removing a user deletes their org memberships. Foreign keys then delete their team memberships and role
-- assignments in those orgs. Restoring the user brings none of it back (FR-011a).
CREATE OR REPLACE FUNCTION "core_platform"."on_user_removed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "core_platform"."org_members" WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "users_on_removed" AFTER UPDATE OF removed_at ON "core_platform"."users"
  FOR EACH ROW WHEN (OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL)
  EXECUTE FUNCTION "core_platform"."on_user_removed"();
--> statement-breakpoint

-- Removing a service account deletes its role assignments and revokes its API keys (FR-011a).
CREATE OR REPLACE FUNCTION "core_platform"."on_service_account_removed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "core_platform"."role_assignments" WHERE service_account_id = NEW.id;
  UPDATE "core_platform"."api_keys" SET revoked_at = now() WHERE service_account_id = NEW.id AND revoked_at IS NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "service_accounts_on_removed" AFTER UPDATE OF removed_at ON "core_platform"."service_accounts"
  FOR EACH ROW WHEN (OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL)
  EXECUTE FUNCTION "core_platform"."on_service_account_removed"();
--> statement-breakpoint

-- No new access to a removed record (FR-011c). Each table names the columns that point at removable records.
CREATE OR REPLACE FUNCTION "core_platform"."reject_link_to_removed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  link record;
  removed boolean;
BEGIN
  FOR link IN
    SELECT * FROM (VALUES
      ('orgs', to_jsonb(NEW) ->> 'org_id'),
      ('users', to_jsonb(NEW) ->> 'user_id'),
      ('teams', to_jsonb(NEW) ->> 'team_id'),
      ('apps', to_jsonb(NEW) ->> 'app_id'),
      ('service_accounts', to_jsonb(NEW) ->> 'service_account_id')
    ) AS links (target, id)
    WHERE id IS NOT NULL
  LOOP
    EXECUTE format('SELECT removed_at IS NOT NULL FROM "core_platform".%I WHERE id = $1', link.target)
      INTO removed USING link.id::uuid;
    IF removed THEN
      RAISE EXCEPTION 'Can''t add % to a removed record in %. Restore it first.', TG_TABLE_NAME, link.target
        USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "org_members_reject_removed" BEFORE INSERT ON "core_platform"."org_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "team_members_reject_removed" BEFORE INSERT ON "core_platform"."team_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "role_assignments_reject_removed" BEFORE INSERT ON "core_platform"."role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "api_keys_reject_removed" BEFORE INSERT ON "core_platform"."api_keys"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
