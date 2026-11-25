/**
 * The operator CLI for the audit log (008 research R13, contracts/release.md "CLI additions"; FR-020, FR-022,
 * FR-022a). It needs direct database access and acts as the installation: it lists and exports any org's records or
 * the installation's own, sets retention, and runs the daily retention job. Exports and changes are recorded with the
 * operator actor.
 */
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_RECORD_KINDS,
  AUDIT_RETENTION_DAYS,
  MAX_AUDIT_EXPORT_ROWS,
} from "../db/schema/constants";
import { orgs } from "../db/schema/identity";
import { RETENTION_BATCH } from "../server/audit/create-audit";
import { AuditExportTooLargeError, exportIn } from "../server/audit/export";
import { type AuditFilters, type AuditScope, parseFilters } from "../server/audit/query";
import { listIn, type ReadContext } from "../server/audit/records";
import { runRetention, setRetention } from "../server/audit/retention";
import { sealAuditLog, verifyAuditLog } from "../server/audit/segments";
import { CorePlatformAdminError } from "../server/auth/admin";
import { buildDefinition } from "../server/authz/schema";
import { trustedDatabase } from "../server/trust/database";
import { keysOf } from "../server/trust/verify";
import { EXIT_CODES } from "./db-usage";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

type Spec = { options: string[]; flags?: string[] };

const FILTERS = [
  "from?",
  "to?",
  "kind?",
  "actor-type?",
  "actor-id?",
  "action?",
  "resource-type?",
  "resource-id?",
  "decision?",
  "app?",
  "source?",
  "module?",
];

const COMMANDS: Record<string, Spec> = {
  "audit list": { options: ["org?", ...FILTERS, "limit?"], flags: ["installation", "json"] },
  "audit export": { options: ["org?", ...FILTERS, "out"], flags: ["installation"] },
  "audit retention set": { options: ["org?", "days"], flags: ["installation"] },
  "audit retention run": { options: ["limit?"] },
  "audit verify": { options: [] },
};

export type AuditCommand = {
  command: string;
  options: Record<string, string>;
  flags: Set<string>;
  databaseUrl: string;
};

export function parseAuditArgs(
  args: string[],
  env: Record<string, string | undefined>,
): AuditCommand | { error: string } {
  const name = Object.keys(COMMANDS)
    .sort((a, b) => b.split(" ").length - a.split(" ").length)
    .find((candidate) => args.slice(0, candidate.split(" ").length).join(" ") === candidate);
  if (!name) return { error: `Unknown command: ${args.join(" ")}` };
  const spec = COMMANDS[name] as Spec;
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  let databaseUrl = env.DATABASE_URL;
  const rest = args.slice(name.split(" ").length);
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (!arg.startsWith("--")) return { error: `Unexpected argument: ${arg}` };
    const option = arg.slice(2);
    if (spec.flags?.includes(option)) {
      flags.add(option);
      continue;
    }
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) return { error: `${arg} needs a value` };
    if (option === "database-url") databaseUrl = value;
    else if (spec.options.includes(option) || spec.options.includes(`${option}?`)) options[option] = value;
    else return { error: `Unknown option: ${arg}` };
    index++;
  }
  for (const option of spec.options.filter((candidate) => !candidate.endsWith("?"))) {
    if (!options[option]) return { error: `${name} needs --${option}` };
  }
  if (name !== "audit retention run" && name !== "audit verify" && Boolean(options.org) === flags.has("installation")) {
    return { error: "Pass exactly one of --org and --installation" };
  }
  if (options.kind && !(AUDIT_RECORD_KINDS as readonly string[]).includes(options.kind)) {
    return { error: `--kind must be one of ${AUDIT_RECORD_KINDS.join(", ")}` };
  }
  if (options.module && !/^[a-z][a-z0-9-]{0,62}$/.test(options.module)) {
    return { error: "--module must be a module id, such as notes" };
  }
  if (options["actor-type"] && !(AUDIT_ACTOR_TYPES as readonly string[]).includes(options["actor-type"])) {
    return { error: `--actor-type must be one of ${AUDIT_ACTOR_TYPES.join(", ")}` };
  }
  if (options["actor-id"] && !options["actor-type"]) return { error: "--actor-id needs --actor-type" };
  if (options.decision && !["allow", "deny"].includes(options.decision)) {
    return { error: "--decision must be allow or deny" };
  }
  if (options.limit && !/^[1-9]\d*$/.test(options.limit)) return { error: "--limit must be a positive number" };
  if (
    options.days &&
    options.days !== "forever" &&
    !(AUDIT_RETENTION_DAYS as readonly number[]).includes(Number(options.days))
  ) {
    return { error: `--days must be one of ${AUDIT_RETENTION_DAYS.join(", ")} or forever` };
  }
  if (options.app && options.app.length > 0 && flags.has("installation")) {
    return { error: "--app applies to an org's records, not the installation's" };
  }
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, flags, databaseUrl };
}

export type AuditCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  db?: CorePlatformDatabase;
  /** For tests: a lower export cap and retention batch. */
  limits?: { exportRows?: number; retentionBatch?: number };
};

class NotFound extends Error {}
const CLI = { type: "system" as const, label: "core-platform CLI" };

/** An org by its address: the live one, or else the most recently removed, so deleted orgs' records stay readable. */
async function orgBySlug(db: CorePlatformDatabase, slug: string): Promise<string> {
  const [row] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(eq(orgs.slug, slug))
    .orderBy(sql`${orgs.removedAt} is null desc`, desc(orgs.removedAt))
    .limit(1);
  if (!row) throw new NotFound();
  return row.id;
}

function filtersOf(options: Record<string, string>): AuditFilters {
  return {
    from: options.from,
    to: options.to,
    kind: options.kind as AuditFilters["kind"],
    actor: options["actor-type"] ? { type: options["actor-type"] as "user", id: options["actor-id"] } : undefined,
    action: options.action,
    resourceType: options["resource-type"],
    resourceId: options["resource-id"],
    decision: options.decision as AuditFilters["decision"],
    appId: options.app,
    source: options.source,
    module: options.module,
  };
}

async function scopeOf(db: CorePlatformDatabase, command: AuditCommand): Promise<AuditScope> {
  if (command.flags.has("installation")) return { kind: "installation" };
  return { kind: "org", orgId: await orgBySlug(db, String(command.options.org)), apps: null };
}

const cell = (value: string | null | undefined) => value ?? "-";

async function run(command: AuditCommand, db: CorePlatformDatabase, context: AuditCliContext): Promise<number> {
  const { options } = command;
  const reading: ReadContext = { db, definition: buildDefinition([]) };
  if (command.command === "audit verify") {
    // The chain covers records once they're a minute old; close what's ready first, so the check is current.
    const keys = await keysOf(db);
    await sealAuditLog(db, keys);
    const { segments, problems } = await verifyAuditLog(db, keys);
    for (const problem of problems) {
      context.error(
        `${problem.scope}${problem.segment === null ? "" : ` segment ${problem.segment}`}${problem.recordId ? ` record ${problem.recordId}` : ""}: ${problem.problem}`,
      );
    }
    if (problems.length) {
      context.error(`${problems.length} problem(s) in the audit log's chain (docs/security.md).`);
      return EXIT_CODES.failed;
    }
    context.log(`The audit log is intact: ${segments} segment(s), each record matching its checksum.`);
    return EXIT_CODES.ok;
  }
  if (command.command === "audit list") {
    const filters = parseFilters(filtersOf(options));
    const scope = await scopeOf(db, command);
    const page = await listIn(reading, scope, filters, {
      limit: options.limit ? Number(options.limit) : 25,
    });
    if (command.flags.has("json")) {
      context.log(JSON.stringify(page.items, null, 2));
      return EXIT_CODES.ok;
    }
    if (page.items.length === 0) context.log("No records match.");
    for (const record of page.items) {
      const resource = record.resource.type ? `${record.resource.type}:${cell(record.resource.id)}` : "-";
      context.log(
        [
          record.at,
          record.module ? `${record.kind}:${record.module.id}` : record.kind,
          `${record.actor.type}:${cell(record.actor.label ?? record.actor.id)}`,
          record.action,
          resource,
          cell(record.app?.name ?? record.app?.id),
          cell(record.decision),
          record.source,
          record.itemCount > 0 ? `${record.itemCount} items` : "",
        ]
          .join("  ")
          .trimEnd(),
      );
    }
    if (page.next) context.log("More records match: narrow the date range, or raise --limit (at most 100).");
    return EXIT_CODES.ok;
  }
  if (command.command === "audit export") {
    const filters = parseFilters(filtersOf(options));
    const scope = await scopeOf(db, command);
    const result = await exportIn(reading, scope, filters, {
      cap: context.limits?.exportRows ?? MAX_AUDIT_EXPORT_ROWS,
      before: new Date(),
      actor: CLI,
      source: "cli",
    });
    await pipeline(
      Readable.fromWeb(result.stream as Parameters<typeof Readable.fromWeb>[0]),
      createWriteStream(String(options.out)),
    );
    context.log(`Exported ${result.count} record(s) to ${options.out}.`);
    return EXIT_CODES.ok;
  }
  if (command.command === "audit retention set") {
    const days = options.days === "forever" ? null : (Number(options.days) as 365);
    const target = command.flags.has("installation")
      ? ({ installation: true } as const)
      : { orgId: await orgBySlug(db, String(options.org)) };
    const result = await setRetention(db, target, days, CLI);
    const period = (value: number | null) => (value === null ? "forever" : `${value} days`);
    context.log(
      `Audit retention for ${command.flags.has("installation") ? "the installation" : options.org}: ${period(result.before)} → ${period(result.after)}. It applies at the next run.`,
    );
    return EXIT_CODES.ok;
  }
  // audit retention run
  const result = await runRetention(db, {
    batch: context.limits?.retentionBatch ?? RETENTION_BATCH,
    limit: options.limit ? Number(options.limit) : undefined,
    source: "cli",
  });
  context.log(`Removed ${result.removed} audit record(s) from ${result.orgs} org(s) and the installation.`);
  return EXIT_CODES.ok;
}

export async function runAuditCommand(command: AuditCommand, context: AuditCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? trustedDatabase(drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  try {
    return await run(command, db, context);
  } catch (error) {
    if (error instanceof NotFound || (error instanceof CorePlatformAdminError && error.code === "not-found")) {
      context.error("Not found.");
      return EXIT_CODES.notFound;
    }
    if (error instanceof AuditExportTooLargeError) {
      context.error(error.message);
      return EXIT_CODES.refused;
    }
    if (error instanceof CorePlatformAdminError) {
      context.error(error.message);
      return error.code === "invalid" ? EXIT_CODES.usage : EXIT_CODES.refused;
    }
    context.error(error instanceof Error ? error.message : String(error));
    return EXIT_CODES.failed;
  } finally {
    await pool?.end();
  }
}
