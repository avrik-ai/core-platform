-- Rules for feature 005's tables that constraints can't express (specs/005-orgs-users-teams-apps/data-model.md).
-- tests/db/integrity/directory.test.ts covers each one.

-- Turning a module on or off in an App changes decisions (the module-off rule, research R9), so it bumps the org's
-- authz version like feature 004's access-relevant changes.
CREATE TRIGGER "apps_modules_bump_authz" AFTER UPDATE OF enabled_modules ON "core_platform"."apps"
  FOR EACH ROW WHEN (OLD.enabled_modules IS DISTINCT FROM NEW.enabled_modules)
  EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint

-- An org's logo must be an org_logo image of the same org.
CREATE OR REPLACE FUNCTION "core_platform"."check_org_logo"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.logo_image_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "core_platform"."images"
    WHERE id = NEW.logo_image_id AND kind = 'org_logo' AND org_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'An org''s logo must be one of its own logo images'
      USING ERRCODE = 'check_violation', TABLE = 'orgs';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orgs_check_logo" BEFORE INSERT OR UPDATE OF logo_image_id ON "core_platform"."orgs"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_org_logo"();
--> statement-breakpoint

-- An invitation's roles must be built-in roles or the org's own, and their Apps the org's own.
CREATE OR REPLACE FUNCTION "core_platform"."check_invitation_roles"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry jsonb;
BEGIN
  FOR entry IN SELECT * FROM jsonb_array_elements(NEW.roles) LOOP
    IF jsonb_typeof(entry -> 'roleId') <> 'string' OR NOT EXISTS (
      SELECT 1 FROM "core_platform"."roles"
      WHERE id::text = entry ->> 'roleId' AND (org_id IS NULL OR org_id = NEW.org_id)
    ) THEN
      RAISE EXCEPTION 'An invitation can only give built-in roles or the org''s own roles'
        USING ERRCODE = 'check_violation', TABLE = 'invitations';
    END IF;
    IF jsonb_typeof(entry -> 'appId') = 'string' AND NOT EXISTS (
      SELECT 1 FROM "core_platform"."apps" WHERE id::text = entry ->> 'appId' AND org_id = NEW.org_id
    ) THEN
      RAISE EXCEPTION 'An invitation can only give roles in the org''s own Apps'
        USING ERRCODE = 'check_violation', TABLE = 'invitations';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "invitations_check_roles" BEFORE INSERT ON "core_platform"."invitations"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_invitation_roles"();
--> statement-breakpoint

CREATE TRIGGER "invitations_set_updated_at" BEFORE UPDATE ON "core_platform"."invitations"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
