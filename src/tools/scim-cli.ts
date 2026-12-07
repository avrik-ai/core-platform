/**
 * The operator CLI for SCIM provisioning (docs/identity-providers.md). It needs direct database access and the
 * installation key, like `core-platform migrate`, and works whether or not a console has SCIM on. It acts as the
 * installation: audit records have actor_type "system".
 */
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { orgs } from "../db/schema/identity";
import { connectForCommand } from "../server/identity/command-services";
import { describeChange, reconcileOrg } from "../server/identity/scim/reconcile";
import { releaseOrg } from "../server/identity/scim/release";
import { describeError } from "../server/shared/log-error";
import { EXIT_CODES } from "./db-usage";

const COMMANDS = ["reconcile", "release"] as const;

export type ScimCommand = {
  command: (typeof COMMANDS)[number];
  org: string;
  yes: boolean;
  json: boolean;
  databaseUrl: string;
};

export function parseScimArgs(
  args: string[],
  env: Record<string, string | undefined>,
): ScimCommand | { error: string } {
  const command = COMMANDS.find((name) => name === args[1]);
  if (args[0] !== "scim" || !command) return { error: `Unknown command: ${args.join(" ")}` };
  let org: string | undefined;
  let databaseUrl = env.DATABASE_URL;
  let yes = false;
  let json = false;
  for (let index = 2; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "--org" || arg === "--database-url") {
      const value = args[++index];
      if (!value || value.startsWith("--")) return { error: `${arg} needs a value` };
      if (arg === "--org") org = value;
      else databaseUrl = value;
    } else if (arg === "--yes") yes = true;
    else if (arg === "--json") json = true;
    else return { error: arg.startsWith("--") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}` };
  }
  if (!org) return { error: `scim ${command} needs --org` };
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command, org, yes, json, databaseUrl };
}

export type ScimCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: a database to use instead of connecting to the command's URL. */
  db?: CorePlatformDatabase;
};

async function reconcile(orgId: string, command: ScimCommand, context: ScimCliContext) {
  const report = await reconcileOrg(orgId, { apply: command.yes });
  if (command.json) return context.log(JSON.stringify({ org: command.org, ...report }, null, 2));
  if (report.changes.length === 0) return context.log(`${command.org}: members and teams match the SCIM directory.`);
  for (const change of report.changes) context.log(describeChange(change));
  context.log(
    report.applied
      ? `Made ${report.changes.length} change(s) in ${command.org}.`
      : `${report.changes.length} change(s) needed in ${command.org}. Run again with --yes to make them.`,
  );
}

async function release(orgId: string, command: ScimCommand, context: ScimCliContext) {
  const report = await releaseOrg({ system: "operator CLI" }, orgId, { apply: command.yes });
  if (command.json) return context.log(JSON.stringify({ org: command.org, ...report }, null, 2));
  if (report.tokens.length + report.members + report.teams === 0) {
    return context.log(`${command.org}: SCIM manages nothing here.`);
  }
  for (const token of report.tokens) context.log(`${report.applied ? "revoked" : "revoke"} token "${token.name}"`);
  const managed = `${report.members} member(s) and ${report.teams} team(s)`;
  context.log(
    report.applied
      ? `Released ${managed} in ${command.org}. They keep their access, and admins manage them now.`
      : `This releases ${managed} in ${command.org}. They keep their access, and admins manage them. Run again with --yes to do it.`,
  );
}

export async function runScimCommand(command: ScimCommand, context: ScimCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? (drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  try {
    const [org] = await db
      .select({ id: orgs.id })
      .from(orgs)
      .where(and(eq(orgs.slug, command.org), isNull(orgs.removedAt)));
    if (!org) {
      context.error(`No org with the address "${command.org}".`);
      return EXIT_CODES.notFound;
    }
    connectForCommand(db);
    await (command.command === "reconcile" ? reconcile : release)(org.id, command, context);
    return EXIT_CODES.ok;
  } catch (error) {
    context.error(describeError(error));
    return EXIT_CODES.failed;
  } finally {
    await pool?.end();
  }
}
