-- Rules for feature 004's tables that constraints can't express (specs/004-authorization/data-model.md).
-- tests/db/integrity/authz.test.ts covers each one.

-- Feature 002's role-assignment rule, extended: an app_only role (App Admin) is assigned only for one App (FR-020a).
CREATE OR REPLACE FUNCTION "core_platform"."check_role_assignment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  role_org uuid;
  role_scope text;
BEGIN
  SELECT org_id, scope INTO role_org, role_scope FROM "core_platform"."roles" WHERE id = NEW.role_id;
  IF role_org IS NOT NULL AND role_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'A role assignment can''t use another org''s role'
      USING ERRCODE = 'check_violation', TABLE = 'role_assignments';
  END IF;
  IF role_scope = 'org' AND NEW.app_id IS NOT NULL THEN
    RAISE EXCEPTION 'An org-scoped role can''t be assigned to one App'
      USING ERRCODE = 'check_violation', TABLE = 'role_assignments';
  END IF;
  IF role_scope = 'app_only' AND NEW.app_id IS NULL THEN
    RAISE EXCEPTION 'This role can only be assigned for one App'
      USING ERRCODE = 'check_violation', TABLE = 'role_assignments';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Built-in roles, permission sets and their policies change only through the built-in sync (research R7), which sets
-- core_platform.builtin_sync for its transaction.
CREATE OR REPLACE FUNCTION "core_platform"."protect_builtin"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.org_id IS NULL AND coalesce(current_setting('core_platform.builtin_sync', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Built-in % can''t be changed', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', TABLE = TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "roles_protect_builtin" BEFORE UPDATE OR DELETE ON "core_platform"."roles"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."protect_builtin"();
--> statement-breakpoint
CREATE TRIGGER "permission_sets_protect_builtin" BEFORE UPDATE OR DELETE ON "core_platform"."permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."protect_builtin"();
--> statement-breakpoint
CREATE TRIGGER "policies_protect_builtin" BEFORE UPDATE OR DELETE ON "core_platform"."policies"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."protect_builtin"();
--> statement-breakpoint
CREATE TRIGGER "role_permission_sets_protect_builtin" BEFORE UPDATE OR DELETE ON "core_platform"."role_permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."protect_builtin"();
--> statement-breakpoint

-- Versions are append-only, and so are the policies generated from them (FR-028).
CREATE OR REPLACE FUNCTION "core_platform"."reject_version_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Permission set versions can''t be changed or deleted; save a new version instead'
    USING ERRCODE = 'check_violation', TABLE = 'permission_set_versions';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "permission_set_versions_append_only" BEFORE UPDATE OR DELETE ON "core_platform"."permission_set_versions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_version_change"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."reject_generated_policy_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.permission_set_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'Generated policies can''t be changed or deleted'
      USING ERRCODE = 'check_violation', TABLE = 'policies';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "policies_generated_immutable" BEFORE UPDATE OR DELETE ON "core_platform"."policies"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_generated_policy_change"();
--> statement-breakpoint

-- Same org and kind: a role includes only role-kind sets that aren't removed, built-in or in its own org, and a built-in
-- role includes only built-in sets. A version and its policies belong to their set's org.
CREATE OR REPLACE FUNCTION "core_platform"."check_role_permission_set"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  role_org uuid;
  set_org uuid;
  set_kind text;
  set_removed timestamptz;
BEGIN
  SELECT org_id INTO role_org FROM "core_platform"."roles" WHERE id = NEW.role_id;
  SELECT org_id, kind, removed_at INTO set_org, set_kind, set_removed
    FROM "core_platform"."permission_sets" WHERE id = NEW.permission_set_id;
  IF NEW.org_id IS DISTINCT FROM role_org THEN
    RAISE EXCEPTION 'role_permission_sets.org_id must equal the role''s org'
      USING ERRCODE = 'check_violation', TABLE = 'role_permission_sets';
  END IF;
  IF set_kind IS DISTINCT FROM 'role' THEN
    RAISE EXCEPTION 'A role can only include permission sets, not guardrails'
      USING ERRCODE = 'check_violation', TABLE = 'role_permission_sets';
  END IF;
  IF set_removed IS NOT NULL THEN
    RAISE EXCEPTION 'A role can''t include a removed permission set'
      USING ERRCODE = 'check_violation', TABLE = 'role_permission_sets';
  END IF;
  IF set_org IS NOT NULL AND set_org IS DISTINCT FROM role_org THEN
    RAISE EXCEPTION 'A role can only include built-in permission sets or ones in its own org'
      USING ERRCODE = 'check_violation', TABLE = 'role_permission_sets';
  END IF;
  IF role_org IS NULL AND set_org IS NOT NULL THEN
    RAISE EXCEPTION 'A built-in role can only include built-in permission sets'
      USING ERRCODE = 'check_violation', TABLE = 'role_permission_sets';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "role_permission_sets_check" BEFORE INSERT OR UPDATE ON "core_platform"."role_permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_role_permission_set"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."check_version_org"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  set_org uuid;
BEGIN
  SELECT org_id INTO set_org FROM "core_platform"."permission_sets" WHERE id = NEW.permission_set_id;
  IF NEW.org_id IS DISTINCT FROM set_org THEN
    RAISE EXCEPTION 'A permission set version belongs to its set''s org'
      USING ERRCODE = 'check_violation', TABLE = 'permission_set_versions';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "permission_set_versions_check_org" BEFORE INSERT ON "core_platform"."permission_set_versions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_version_org"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."check_policy_version_org"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  version_org uuid;
BEGIN
  IF NEW.permission_set_version_id IS NOT NULL THEN
    SELECT org_id INTO version_org FROM "core_platform"."permission_set_versions" WHERE id = NEW.permission_set_version_id;
    IF NEW.org_id IS DISTINCT FROM version_org THEN
      RAISE EXCEPTION 'A generated policy belongs to its version''s org'
        USING ERRCODE = 'check_violation', TABLE = 'policies';
    END IF;
    IF NEW.kind <> 'static' THEN
      RAISE EXCEPTION 'Generated policies are static'
        USING ERRCODE = 'check_violation', TABLE = 'policies';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "policies_check_version_org" BEFORE INSERT ON "core_platform"."policies"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_policy_version_org"();
--> statement-breakpoint

-- Version counters (research R8): bumped only when access-relevant data changes, so caches reload on the next request
-- and routine activity, such as feature 003's last_used_at and last_sso_at updates, never makes them reload.
CREATE OR REPLACE FUNCTION "core_platform"."bump_authz_version"(org uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "core_platform"."authz_versions" (key, version)
    VALUES (CASE WHEN org IS NULL THEN 'builtins' ELSE 'org:' || org::text END, 1)
  ON CONFLICT (key) DO UPDATE
    SET version = "core_platform"."authz_versions".version + 1, updated_at = now();
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."bump_authz_version_for_row"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM "core_platform"."bump_authz_version"(OLD.org_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.org_id IS DISTINCT FROM OLD.org_id) THEN
    PERFORM "core_platform"."bump_authz_version"(NEW.org_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "role_assignments_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "role_permission_sets_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."role_permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "permission_sets_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "permission_set_versions_bump_authz" AFTER INSERT ON "core_platform"."permission_set_versions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "roles_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."roles"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "team_members_bump_authz" AFTER INSERT OR DELETE ON "core_platform"."team_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "org_members_bump_authz" AFTER INSERT OR DELETE ON "core_platform"."org_members"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "org_members_status_bump_authz" AFTER UPDATE OF status ON "core_platform"."org_members"
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "teams_removal_bump_authz" AFTER UPDATE OF removed_at ON "core_platform"."teams"
  FOR EACH ROW WHEN (OLD.removed_at IS DISTINCT FROM NEW.removed_at)
  EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "apps_removal_bump_authz" AFTER UPDATE OF removed_at ON "core_platform"."apps"
  FOR EACH ROW WHEN (OLD.removed_at IS DISTINCT FROM NEW.removed_at)
  EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint
CREATE TRIGGER "service_accounts_bump_authz" AFTER UPDATE OF removed_at, status ON "core_platform"."service_accounts"
  FOR EACH ROW WHEN (OLD.removed_at IS DISTINCT FROM NEW.removed_at OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();
--> statement-breakpoint

CREATE TRIGGER "permission_sets_set_updated_at" BEFORE UPDATE ON "core_platform"."permission_sets"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "authz_versions_set_updated_at" BEFORE UPDATE ON "core_platform"."authz_versions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
