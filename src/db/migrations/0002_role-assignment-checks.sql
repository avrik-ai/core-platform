-- Rules for roles and role assignments that constraints can't express (data-model.md, research R8).
-- tests/db/integrity/role-assignments.test.ts and same-org.test.ts cover each one.

-- A role's template is a built-in policy or one in the role's org (FR-006). A role's org and scope never change,
-- because its assignments were checked against them.
CREATE OR REPLACE FUNCTION "core_platform"."check_role"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  policy_org uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.scope IS DISTINCT FROM OLD.scope) THEN
    RAISE EXCEPTION 'A role''s org and scope can''t change after it''s created'
      USING ERRCODE = 'check_violation', TABLE = 'roles';
  END IF;
  IF NEW.template_id IS NOT NULL THEN
    SELECT org_id INTO policy_org FROM "core_platform"."policies" WHERE id = NEW.template_id;
    IF policy_org IS NOT NULL AND policy_org IS DISTINCT FROM NEW.org_id THEN
      RAISE EXCEPTION 'A role''s template must be a built-in policy or one in the role''s org'
        USING ERRCODE = 'check_violation', TABLE = 'roles';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "roles_check" BEFORE INSERT OR UPDATE ON "core_platform"."roles"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_role"();
--> statement-breakpoint

-- The assigned role is built-in or belongs to the assignment's org, and an org-scoped role covers the whole org,
-- never one App (FR-005).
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
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "role_assignments_check" BEFORE INSERT OR UPDATE ON "core_platform"."role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_role_assignment"();
