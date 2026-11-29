-- The sealing trigger records a row only when the platform wrote it: its own statement, a foreign key's action, or
-- one of its own trigger functions. A write made by a trigger or function outside core_platform is refused, so code
-- added to another table can't have a record sealed during one of the platform's changes (docs/security.md).
CREATE OR REPLACE FUNCTION "core_platform"."trust_touch"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  stack text;
BEGIN
  IF coalesce(current_setting('core_platform.trust', true), '') <> 'on' THEN
    IF coalesce(current_setting('core_platform.trust_bypass', true), '') = 'on' THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM "core_platform"."trust_meta" WHERE protected_at IS NOT NULL) THEN
      RAISE EXCEPTION '%.% is sealed: change it through core-platform, not with SQL', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NULL;
  END IF;
  GET DIAGNOSTICS stack = PG_CONTEXT;
  IF position(E'\n' in stack) > 0 AND EXISTS (
    SELECT 1 FROM regexp_split_to_table(stack, E'\n') AS frame
     WHERE frame !~ '^(PL/pgSQL function core_platform\.[a-z_]+\(\) line [0-9]+ at [A-Za-z ]+|SQL statement ".*")$'
  ) THEN
    RAISE EXCEPTION '%.% is sealed: a trigger or function outside core-platform tried to change it', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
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
