-- Audit records are append-only, whichever connection tries to change them (FR-014, research R11).
-- A later retention feature replaces this with its own controlled path. tests/db/integrity/audit.test.ts covers it.
CREATE OR REPLACE FUNCTION "core_platform"."reject_audit_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit records are append-only: % isn''t allowed', TG_OP
    USING ERRCODE = 'restrict_violation', TABLE = 'audit_log';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_log_append_only" BEFORE UPDATE OR DELETE ON "core_platform"."audit_log"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_audit_change"();
--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "core_platform"."audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "core_platform"."reject_audit_change"();
