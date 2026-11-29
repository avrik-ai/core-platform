-- Audit records older than their retention period are removed through one function, which runs as the role that owns
-- the tables. The append-only trigger used to let any role delete records over a year old once it had set
-- core_platform.audit_retention, which any role can set. It now also requires the role to own the audit log, so a
-- runtime role that doesn't own the tables can remove only what the function removes (docs/database.md, section 8).
CREATE OR REPLACE FUNCTION "core_platform"."reject_audit_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND current_setting('core_platform.audit_retention', true) = 'on'
    AND OLD.at < now() - interval '365 days'
    AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'USAGE') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit records are append-only: % isn''t allowed', TG_OP
    USING ERRCODE = 'restrict_violation', TABLE = 'audit_log';
END;
$$;
--> statement-breakpoint
-- Removes up to "batch" of one org's records (or the installation's own, for a null org) older than "cutoff", oldest
-- first, and returns their times. It never removes a record younger than the retention period stored for that org or
-- the installation, whatever cutoff it's given, and removes nothing where records are kept forever.
CREATE OR REPLACE FUNCTION "core_platform"."remove_expired_audit"("scope_org" uuid, "cutoff" timestamptz, "batch" integer)
  RETURNS SETOF timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  days integer;
  effective timestamptz;
BEGIN
  IF scope_org IS NULL THEN
    SELECT s.audit_retention_days INTO days FROM "core_platform"."installation_settings" s LIMIT 1;
  ELSE
    SELECT o.audit_retention_days INTO days FROM "core_platform"."orgs" o WHERE o.id = scope_org;
  END IF;
  IF days IS NULL OR batch IS NULL OR batch < 1 THEN
    RETURN;
  END IF;
  effective := least(cutoff, now() - make_interval(days => days));
  PERFORM set_config('core_platform.audit_retention', 'on', true);
  RETURN QUERY
    DELETE FROM "core_platform"."audit_log" a
     WHERE a.id IN (
       SELECT l.id FROM "core_platform"."audit_log" l
        WHERE l.org_id IS NOT DISTINCT FROM scope_org AND l.at < effective
        ORDER BY l.at, l.id LIMIT batch)
    RETURNING a.at;
  PERFORM set_config('core_platform.audit_retention', 'off', true);
END;
$$;
--> statement-breakpoint
-- Only roles that are granted it may run it; the owner always may.
REVOKE ALL ON FUNCTION "core_platform"."remove_expired_audit"(uuid, timestamptz, integer) FROM PUBLIC;
