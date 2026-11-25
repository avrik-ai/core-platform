-- Policy text is stored encrypted (src/server/trust/cipher.ts). `core-platform trust upgrade` encrypts what was stored
-- in the clear, which changes a generated policy's text: allowed only then, and only for that column and its seal.
CREATE OR REPLACE FUNCTION "core_platform"."reject_generated_policy_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "core_platform"."only_seal_changed"(to_jsonb(OLD), to_jsonb(NEW)) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND coalesce(current_setting('core_platform.policy_encryption', true), '') = 'on'
     AND (to_jsonb(OLD) - 'cedar_text' - 'seal' - 'updated_at') = (to_jsonb(NEW) - 'cedar_text' - 'seal' - 'updated_at') THEN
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
$$;
