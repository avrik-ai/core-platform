/**
 * The database side of sealing. A trigger on every sealed table records each row a transaction inserts, changes or
 * deletes, with its old values, in a temporary table only that transaction's session can see. The platform then seals
 * exactly those rows before it commits (database.ts). Outside a platform transaction, once the installation is
 * protected, the trigger refuses the change, so a change made by hand fails loudly instead of leaving a row that no
 * longer verifies. That refusal is a convenience, not the protection: someone who turns the triggers off still can't
 * make a row the platform accepts.
 *
 * The migration that installs these is generated from this file (`TRUST_TRIGGERS_SQL`), and
 * tests/unit/trust/registry.test.ts fails when they differ.
 */
import "server-only";

import { describeTable, SEALED_TABLES, type SealedTable, type SealedTableDefinition } from "./registry";
import { createHash } from "node:crypto";

/** The trigger function's body, exactly as the migration writes it. Its hash is checked before every seal. */
export const TOUCH_FUNCTION_BODY = `
BEGIN
  IF coalesce(current_setting('core_platform.trust', true), '') <> 'on' THEN
    IF coalesce(current_setting('core_platform.trust_bypass', true), '') = 'on' THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM "core_platform"."trust_meta" WHERE protected_at IS NOT NULL) THEN
      RAISE EXCEPTION 'core_platform.% is sealed: change it through core-platform, not with SQL', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NULL;
  END IF;
  INSERT INTO pg_temp.trust_touched (tbl, pk, old)
    SELECT TG_TABLE_NAME,
      (SELECT jsonb_agg(to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) -> k ORDER BY n)
         FROM unnest(TG_ARGV) WITH ORDINALITY AS a(k, n)),
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END
    ON CONFLICT (tbl, pk) DO NOTHING;
  RETURN NULL;
END;
`;

export const TOUCH_FUNCTION_MD5 = createHash("md5").update(TOUCH_FUNCTION_BODY).digest("hex");

/** The temporary table the trigger writes to, created at the start of every platform transaction. */
export const TOUCHED_TABLE_SQL =
  "CREATE TEMP TABLE IF NOT EXISTS trust_touched (tbl text NOT NULL, pk jsonb NOT NULL, old jsonb, PRIMARY KEY (tbl, pk)) ON COMMIT DELETE ROWS";

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function tableTriggers(table: SealedTable): string {
  const target = `${quote(table.schema)}.${quote(table.name)}`;
  const keys = table.primaryKey.map((property) => `'${table.columns[property]?.name}'`).join(", ");
  const sealedColumns = table.sealed.map((property) => quote(table.columns[property]?.name as string));
  const changed = `ROW(${sealedColumns.map((column) => `OLD.${column}`).join(", ")}) IS DISTINCT FROM ROW(${sealedColumns.map((column) => `NEW.${column}`).join(", ")})`;
  return [
    `CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON ${target}`,
    `  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"(${keys});`,
    `--> statement-breakpoint`,
    `CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON ${target}`,
    `  FOR EACH ROW WHEN (${changed})`,
    `  EXECUTE FUNCTION "core_platform"."trust_touch"(${keys});`,
    `--> statement-breakpoint`,
  ].join("\n");
}

/** The SQL that installs the function and every table's triggers. */
export function trustTriggersSql(tables: SealedTable[] = SEALED_TABLES): string {
  return [
    `CREATE OR REPLACE FUNCTION "core_platform"."trust_touch"() RETURNS trigger LANGUAGE plpgsql AS $$${TOUCH_FUNCTION_BODY}$$;`,
    `--> statement-breakpoint`,
    ...tables.map(tableTriggers),
  ].join("\n");
}

/** Per-table indexes that load a credential group's rows. */
export const CREDENTIAL_GROUP_INDEXES = [
  `CREATE INDEX IF NOT EXISTS "users_trust_group_idx" ON "core_platform"."users" (right(id::text, 2));`,
  `CREATE INDEX IF NOT EXISTS "accounts_trust_group_idx" ON "core_platform"."accounts" (right(user_id::text, 2));`,
  `CREATE INDEX IF NOT EXISTS "api_keys_trust_group_idx" ON "core_platform"."api_keys" (right(user_id::text, 2)) WHERE org_id IS NULL;`,
];

/**
 * The triggers an extension's own migration installs on its sealed tables: the platform's function, on each table.
 * The function itself is the platform's, installed by its migrations; an extension never redefines it.
 */
export function sealedTableTriggersSql(definitions: readonly SealedTableDefinition[]): string {
  return definitions.map((definition) => tableTriggers(describeTable(definition))).join("\n");
}
