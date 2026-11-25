/**
 * The operator CLI for service accounts and keys (feature 008, research R13). It needs direct database access and acts
 * as the installation, as feature 004's CLI does: it may manage any service account, skips the refusal to give access
 * the operator doesn't hold, and records each change with the operator as the actor. It replaces inserting keys in SQL.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { serviceAccounts } from "../db/schema/access";
import { apps } from "../db/schema/apps";
import { KEY_OVERLAPS, SERVICE_ACCOUNT_KEY_DAYS } from "../db/schema/constants";
import { orgs } from "../db/schema/identity";
import { CorePlatformAdminError } from "../server/auth/admin";
import type { AdminActor } from "../server/authz/admin";
import { createKeyAs, revokeKeyAs, rotateKeyAs } from "../server/keys/keys";
import { createServiceAccountAs, listServiceAccountsAs } from "../server/keys/service-accounts";
import { trustedDatabase } from "../server/trust/database";
import { operatorInternals } from "./authz-cli";
import { EXIT_CODES } from "./db-usage";

type Spec = { options: string[] };

const COMMANDS: Record<string, Spec> = {
  "keys sa list": { options: ["org", "app?"] },
  "keys sa create": { options: ["org", "name", "app?", "description?"] },
  "keys create": { options: ["org", "service-account", "name", "days", "app?"] },
  "keys rotate": { options: ["org", "id", "overlap"] },
  "keys revoke": { options: ["org", "id"] },
};

export type KeysCommand = { command: string; options: Record<string, string>; databaseUrl: string };

export function parseKeysArgs(
  args: string[],
  env: Record<string, string | undefined>,
): KeysCommand | { error: string } {
  // Longest first, so "keys sa create" isn't read as "keys create".
  const name = Object.keys(COMMANDS)
    .sort((a, b) => b.split(" ").length - a.split(" ").length)
    .find((candidate) => args.slice(0, candidate.split(" ").length).join(" ") === candidate);
  if (!name) return { error: `Unknown command: ${args.join(" ")}` };
  const spec = COMMANDS[name] as Spec;
  const rest = args.slice(name.split(" ").length);
  const options: Record<string, string> = {};
  let databaseUrl = env.DATABASE_URL;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    const value = rest[index + 1];
    if (!arg.startsWith("--")) return { error: `Unexpected argument: ${arg}` };
    const option = arg.slice(2);
    if (value === undefined || value.startsWith("--")) return { error: `${arg} needs a value` };
    if (option === "database-url") databaseUrl = value;
    else if (spec.options.includes(option) || spec.options.includes(`${option}?`)) options[option] = value;
    else return { error: `Unknown option: ${arg}` };
    index++;
  }
  for (const option of spec.options.filter((candidate) => !candidate.endsWith("?"))) {
    if (!options[option]) return { error: `${name} needs --${option}` };
  }
  // Keys never live forever (FR-004): only the offered lifetimes.
  if ("days" in options && !SERVICE_ACCOUNT_KEY_DAYS.map(String).includes(options.days)) {
    return { error: `--days must be one of ${SERVICE_ACCOUNT_KEY_DAYS.join(", ")}` };
  }
  if ("overlap" in options && !(String(options.overlap) in KEY_OVERLAPS)) {
    return { error: `--overlap must be one of ${Object.keys(KEY_OVERLAPS).join(", ")}` };
  }
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, databaseUrl };
}

export type KeysCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: a database to use instead of connecting to the command's URL. */
  db?: CorePlatformDatabase;
};

class NotFound extends Error {}

async function orgIdOf(db: CorePlatformDatabase, slug: string): Promise<string> {
  const [row] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.slug, slug), isNull(orgs.removedAt)));
  if (!row) throw new NotFound();
  return row.id;
}

async function appIdOf(db: CorePlatformDatabase, orgId: string, slug: string | undefined): Promise<string | null> {
  if (!slug) return null;
  const [row] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), eq(apps.slug, slug), isNull(apps.removedAt)));
  if (!row) throw new NotFound();
  return row.id;
}

async function serviceAccountIdOf(db: CorePlatformDatabase, orgId: string, nameOrId: string): Promise<string> {
  const isId = /^[0-9a-f-]{36}$/i.test(nameOrId);
  const [row] = await db
    .select({ id: serviceAccounts.id })
    .from(serviceAccounts)
    .where(
      and(
        eq(serviceAccounts.orgId, orgId),
        isNull(serviceAccounts.removedAt),
        isId
          ? or(eq(serviceAccounts.id, nameOrId), sql`lower(${serviceAccounts.name}) = lower(${nameOrId})`)
          : sql`lower(${serviceAccounts.name}) = lower(${nameOrId})`,
      ),
    );
  if (!row) throw new NotFound();
  return row.id;
}

async function run(command: KeysCommand, db: CorePlatformDatabase, context: KeysCliContext): Promise<number> {
  const { options } = command;
  const orgId = await orgIdOf(db, String(options.org));
  const actor: AdminActor = { kind: "operator", internals: operatorInternals(db), orgId };

  if (command.command === "keys sa list") {
    const appId = await appIdOf(db, orgId, options.app);
    let cursor: string | null = null;
    let count = 0;
    do {
      const page = await listServiceAccountsAs(actor, { ...(appId ? { appId } : {}), cursor, limit: 100 });
      for (const account of page.items) {
        count++;
        context.log(
          [
            account.id,
            account.name,
            account.appName ? `App ${account.appName}` : "org",
            account.status,
            `${account.usableKeys} usable key${account.usableKeys === 1 ? "" : "s"}`,
          ].join("\t"),
        );
      }
      cursor = page.next;
    } while (cursor);
    if (count === 0) context.log("No service accounts.");
    return EXIT_CODES.ok;
  }
  if (command.command === "keys sa create") {
    const appId = await appIdOf(db, orgId, options.app);
    const account = await createServiceAccountAs(actor, {
      name: String(options.name),
      ...(options.description ? { description: options.description } : {}),
      ...(appId ? { appId } : {}),
    });
    context.log(
      `Created service account ${account.name} (${account.id})${account.appName ? ` in App ${account.appName}` : " for the org"}. It has no roles yet: give it some with core-platform authz role assign.`,
    );
    return EXIT_CODES.ok;
  }
  if (command.command === "keys create") {
    const serviceAccountId = await serviceAccountIdOf(db, orgId, String(options["service-account"]));
    const appId = await appIdOf(db, orgId, options.app);
    const created = await createKeyAs(actor, serviceAccountId, {
      name: String(options.name),
      days: Number(options.days) as 30,
      ...(appId ? { appId } : {}),
    });
    context.log(
      `Created key ${created.summary.name} (${created.summary.id}), expiring ${created.summary.expiresAt}${created.summary.appName ? `, limited to App ${created.summary.appName}` : ""}.`,
    );
    context.log("Copy it now. It isn't shown again:");
    context.log(created.key);
    return EXIT_CODES.ok;
  }
  if (command.command === "keys rotate") {
    const rotated = await rotateKeyAs(actor, String(options.id), { overlap: options.overlap as "1d" });
    context.log(
      rotated.old.overlapEndsAt
        ? `Rotated key ${rotated.old.name}. The old key works until ${rotated.old.overlapEndsAt}.`
        : `Rotated key ${rotated.old.name}. The old key no longer works.`,
    );
    context.log(
      `New key ${rotated.summary.id}, expiring ${rotated.summary.expiresAt}. Copy it now. It isn't shown again:`,
    );
    context.log(rotated.key);
    return EXIT_CODES.ok;
  }
  // keys revoke
  const revoked = await revokeKeyAs(actor, String(options.id));
  context.log(`Revoked key ${revoked.name} (${revoked.prefix}). It's refused from the next request.`);
  return EXIT_CODES.ok;
}

export async function runKeysCommand(command: KeysCommand, context: KeysCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? trustedDatabase(drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  try {
    return await run(command, db, context);
  } catch (error) {
    if (error instanceof NotFound || (error instanceof CorePlatformAdminError && error.code === "not-found")) {
      context.error("Not found.");
      return EXIT_CODES.notFound;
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
