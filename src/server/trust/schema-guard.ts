/**
 * Before the platform seals anything, the schema it writes to must be the one its own migrations made: someone with
 * database access could otherwise add a trigger, a rule, a row policy or a column default that writes a record of
 * their own during one of the platform's changes, and the platform would seal it as its own (docs/security.md).
 *
 * The check compares a fingerprint of the `core_platform` schema with the one its migrations produce, read only from
 * catalog values that don't change between Postgres versions: names, trigger types, function bodies and settings,
 * and the count of rules and row policies. It also requires the session to find Postgres's own functions first, so a
 * function of the same name elsewhere can't stand in for one the trigger uses, and it refuses while any table outside
 * the schema has a rewrite rule. Triggers and functions outside the schema need no check here: the sealing trigger
 * refuses what they write (triggers.ts).
 */
import "server-only";

import { sql } from "drizzle-orm";

import { SCHEMA_FINGERPRINTS } from "./schema-fingerprints";
import { createHash } from "node:crypto";

type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> };

/** The catalog facts the fingerprint covers, one line each, in a fixed order. */
export const SCHEMA_FACTS = sql`
  with rels as (
    select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'core_platform'
  )
  select line from (
    select 1 as part, format('trigger %s.%s type=%s enabled=%s args=%s fn=%s.%s', r.relname, t.tgname, t.tgtype,
                             t.tgenabled, encode(t.tgargs, 'hex'), fn.nspname, p.proname) as line
      from pg_trigger t join rels r on r.oid = t.tgrelid
      join pg_proc p on p.oid = t.tgfoid join pg_namespace fn on fn.oid = p.pronamespace
     where not t.tgisinternal
    union all
    select 2, format('function %s.%s body=%s config=%s definer=%s', n.nspname, p.proname, md5(p.prosrc),
                     coalesce(array_to_string(p.proconfig, ','), ''), p.prosecdef)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'core_platform'
        or p.oid in (select t.tgfoid from pg_trigger t join rels r on r.oid = t.tgrelid)
    union all
    select 3, format('rule %s.%s', r.relname, w.rulename)
      from pg_rewrite w join rels r on r.oid = w.ev_class where w.rulename <> '_RETURN'
    union all
    select 4, format('policy %s.%s', r.relname, p.polname) from pg_policy p join rels r on r.oid = p.polrelid
    union all
    select 5, format('row security %s', c.relname) from pg_class c join rels r on r.oid = c.oid where c.relrowsecurity
    union all
    select 6, format('default %s uses %s.%s', r.relname, fn.nspname, p.proname)
      from pg_attrdef d join rels r on r.oid = d.adrelid
      join pg_depend dep on dep.classid = 'pg_attrdef'::regclass and dep.objid = d.oid
                        and dep.refclassid = 'pg_proc'::regclass
      join pg_proc p on p.oid = dep.refobjid join pg_namespace fn on fn.oid = p.pronamespace
  ) facts order by part, line`;

/** The fingerprint of the schema a database has now. */
export async function schemaFingerprint(db: Executor): Promise<string> {
  const { rows } = await db.execute(SCHEMA_FACTS);
  const text = (rows as { line: string }[]).map((row) => row.line).join("\n");
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The same facts for one table outside the platform's schema, such as an extension's sealed table, with every column
 * default. Functions in `core_platform` are named but not hashed: the platform's own fingerprint covers them, so a
 * new platform version doesn't change an extension's.
 */
function tableFacts(schema: string, name: string) {
  return sql`
  with rels as (
    select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = ${schema} and c.relname = ${name}
  )
  select line from (
    select 1 as part, format('trigger %s.%s type=%s enabled=%s args=%s fn=%s.%s', r.relname, t.tgname, t.tgtype,
                             t.tgenabled, encode(t.tgargs, 'hex'), fn.nspname, p.proname) as line
      from pg_trigger t join rels r on r.oid = t.tgrelid
      join pg_proc p on p.oid = t.tgfoid join pg_namespace fn on fn.oid = p.pronamespace
     where not t.tgisinternal
    union all
    select 2, format('function %s.%s body=%s config=%s definer=%s', n.nspname, p.proname, md5(p.prosrc),
                     coalesce(array_to_string(p.proconfig, ','), ''), p.prosecdef)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname <> 'core_platform'
       and p.oid in (select t.tgfoid from pg_trigger t join rels r on r.oid = t.tgrelid where not t.tgisinternal)
    union all
    select 3, format('rule %s.%s', r.relname, w.rulename)
      from pg_rewrite w join rels r on r.oid = w.ev_class where w.rulename <> '_RETURN'
    union all
    select 4, format('policy %s.%s', r.relname, p.polname) from pg_policy p join rels r on r.oid = p.polrelid
    union all
    select 5, format('row security %s', c.relname) from pg_class c join rels r on r.oid = c.oid where c.relrowsecurity
    union all
    select 6, format('default %s.%s = %s generated=%s', r.relname, a.attname, pg_get_expr(d.adbin, d.adrelid),
                     a.attgenerated)
      from pg_attrdef d join rels r on r.oid = d.adrelid
      join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  ) facts order by part, line`;
}

/** The fingerprint of one table's triggers, their functions, rules, row policies and column defaults. */
export async function tableFingerprint(db: Executor, schema: string, name: string): Promise<string> {
  const { rows } = await db.execute(tableFacts(schema, name));
  const text = (rows as { line: string }[]).map((row) => row.line).join("\n");
  return createHash("sha256").update(text).digest("hex");
}

export type SchemaProblem = { reason: "changed" | "unknown-migration" | "search-path" | "rule"; detail: string };

/**
 * A rewrite rule on any table or view, outside Postgres's own schemas. A rule adds statements to the one the platform
 * ran, with nothing in the call stack to tell them from the platform's, so the sealing trigger can't refuse them the
 * way it refuses another trigger's or function's writes. Views' own `_RETURN` rules aren't counted.
 */
const FOREIGN_RULE = sql`
  select format('%I.%I', n.nspname, c.relname) as relation
    from pg_rewrite w join pg_class c on c.oid = w.ev_class join pg_namespace n on n.oid = c.relnamespace
   where w.rulename <> '_RETURN' and n.nspname not in ('pg_catalog', 'information_schema', 'core_platform')
   order by 1 limit 1`;

/** Why the platform mustn't seal in this database now, or null when it may. */
export async function schemaProblem(db: Executor): Promise<SchemaProblem | null> {
  const { rows } = await db.execute(
    sql`select (select created_at::text from core_platform.__core_platform_migrations order by created_at desc limit 1)
                 as latest,
               (select s from unnest(current_schemas(true)) s where s not like 'pg_temp%' limit 1) as first_schema`,
  );
  const row = rows[0] as { latest?: string | null; first_schema?: string | null } | undefined;
  if (row?.first_schema !== "pg_catalog") {
    return {
      reason: "search-path",
      detail: `The session looks up ${row?.first_schema ?? "another schema"} before pg_catalog.`,
    };
  }
  const expected = SCHEMA_FINGERPRINTS[String(row?.latest ?? "")];
  if (!expected) {
    return {
      reason: "unknown-migration",
      detail: "The database's last platform migration isn't one this version of core-platform knows.",
    };
  }
  const actual = await schemaFingerprint(db);
  if (actual !== expected) {
    return { reason: "changed", detail: "A trigger, rule, row policy, default or function in core_platform changed." };
  }
  const rule = (await db.execute(FOREIGN_RULE)).rows[0] as { relation?: string } | undefined;
  return rule?.relation
    ? { reason: "rule", detail: `${rule.relation} has a rewrite rule, which could add changes to the platform's own.` }
    : null;
}

/**
 * What's wrong with the role this connection uses, or null: a superuser, or a role that owns the platform's tables,
 * can turn off the triggers that guard platform records and change the schema, so anything that can run SQL through
 * the console's connection, such as an injection in a product's module, can too. Seals still catch what it then
 * changes, but the audit log's append-only rule and the retention floor are the database's alone to keep
 * (docs/database.md, section 8).
 */
export async function databaseRoleProblem(db: Executor): Promise<string | null> {
  const { rows } = await db.execute(
    sql`select current_user::text as role,
               coalesce((select rolsuper from pg_roles where rolname = current_user), false) as superuser,
               pg_has_role(current_user, (select relowner from pg_class where oid = 'core_platform.audit_log'::regclass),
                           'USAGE') as owner`,
  );
  const row = rows[0] as { role?: string; superuser?: boolean; owner?: boolean } | undefined;
  if (!row || (!row.superuser && !row.owner)) return null;
  const what = row.superuser ? "a superuser" : "the owner of the core_platform tables";
  return `The database role "${row.role}" is ${what}: it can turn off the triggers that guard platform records. Run the console as a role with only SELECT, INSERT, UPDATE and DELETE on the tables, and keep this one for migrations (docs/database.md, section 8).`;
}
