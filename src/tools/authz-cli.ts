/**
 * The operator CLI for authorization (004 research R20, FR-038). It needs direct database access, like
 * `core-platform migrate`, and acts as the installation: it skips the granting limit (FR-021a) so an operator can set up
 * a new org or recover one, but still refuses to remove an org's last Org Owner. Generated Cedar is visible only here
 * (FR-028).
 */
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { policies, roleAssignments, roles, serviceAccounts } from "../db/schema/access";
import { apps } from "../db/schema/apps";
import { permissionSets, permissionSetVersions } from "../db/schema/authz";
import { orgs, users } from "../db/schema/identity";
import { teams } from "../db/schema/teams";
import { DEMO } from "../db/seed";
import { CorePlatformAdminError } from "../server/auth/admin";
import { ensureReady } from "../server/authz/access";
import {
  type AdminActor,
  assignRoleAs,
  listAssignmentsAs,
  type PrincipalRef,
  unassignRoleAs,
} from "../server/authz/admin";
import {
  createBackendCredential,
  listBackendCredentials,
  revokeBackendCredential,
} from "../server/authz/backend-credentials";
import { ORG_OWNER_ROLE } from "../server/authz/grants";
import type { AuthzInternals } from "../server/authz/internals";
import { buildDefinition } from "../server/authz/schema";
import { SnapshotCache } from "../server/authz/snapshot";
import { policyText } from "../server/trust/cipher";
import { trustedDatabase } from "../server/trust/database";
import { keysOf } from "../server/trust/verify";
import { AUTHZ_USAGE } from "./authz-usage";
import { EXIT_CODES } from "./db-usage";

type Spec = { options: string[] };

const PRINCIPAL = ["user?", "team?", "service-account?"];
const COMMANDS: Record<string, Spec> = {
  "authz role assign": { options: ["org", ...PRINCIPAL, "role", "app?"] },
  "authz role unassign": { options: ["org", ...PRINCIPAL, "role", "app?"] },
  "authz role list": { options: ["org", "user?", "app?"] },
  "authz policies show": { options: ["org", "permission-set", "version?"] },
  "authz backend-key create": { options: ["name"] },
  "authz backend-key list": { options: [] },
  "authz backend-key revoke": { options: ["id"] },
};

export type AuthzCommand = { command: string; options: Record<string, string>; databaseUrl: string };

export function parseAuthzArgs(
  args: string[],
  env: Record<string, string | undefined>,
): AuthzCommand | { error: string } {
  const name = Object.keys(COMMANDS).find(
    (candidate) => args.slice(0, candidate.split(" ").length).join(" ") === candidate,
  );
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
    if (!value || value.startsWith("--")) return { error: `${arg} needs a value` };
    if (option === "database-url") databaseUrl = value;
    else if (spec.options.includes(option) || spec.options.includes(`${option}?`)) options[option] = value;
    else return { error: `Unknown option: ${arg}` };
    index++;
  }
  for (const option of spec.options.filter((candidate) => !candidate.endsWith("?"))) {
    if (!options[option]) return { error: `${name} needs --${option}` };
  }
  if (spec.options.includes("user?") && name !== "authz role list") {
    const given = ["user", "team", "service-account"].filter((option) => options[option]);
    if (given.length !== 1) return { error: `${name} needs exactly one of --user, --team and --service-account` };
  }
  if (options.version && !/^\d+$/.test(options.version)) return { error: "--version must be a number" };
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, databaseUrl };
}

export type AuthzCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: a database to use instead of connecting to the command's URL. */
  db?: CorePlatformDatabase;
};

/** Internals for acting as the installation: the platform's own declaration only, with no console or auth object. */
export function operatorInternals(db: CorePlatformDatabase): AuthzInternals {
  return {
    auth: undefined as never,
    db,
    definition: buildDefinition([]),
    modules: [],
    cache: new SnapshotCache(10),
    synced: null,
    routes: [],
    faults: { failSnapshot: 0 },
  };
}

class NotFound extends Error {}

async function orgId(db: CorePlatformDatabase, slug: string): Promise<string> {
  const [row] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.slug, slug), isNull(orgs.removedAt)));
  if (!row) throw new NotFound();
  return row.id;
}

async function appId(db: CorePlatformDatabase, org: string, slug: string | undefined): Promise<string | null> {
  if (!slug) return null;
  const [row] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.orgId, org), eq(apps.slug, slug), isNull(apps.removedAt)));
  if (!row) throw new NotFound();
  return row.id;
}

async function principal(
  db: CorePlatformDatabase,
  org: string,
  options: Record<string, string>,
): Promise<PrincipalRef> {
  if (options.user) {
    const [row] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(sql`lower(${users.email}) = ${options.user.toLowerCase()}`, isNull(users.removedAt)));
    if (!row) throw new NotFound();
    return { type: "user", id: row.id };
  }
  if (options.team) {
    const [row] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(
        and(eq(teams.orgId, org), sql`lower(${teams.name}) = ${options.team.toLowerCase()}`, isNull(teams.removedAt)),
      );
    if (!row) throw new NotFound();
    return { type: "team", id: row.id };
  }
  const [row] = await db
    .select({ id: serviceAccounts.id })
    .from(serviceAccounts)
    .where(
      and(
        eq(serviceAccounts.orgId, org),
        sql`lower(${serviceAccounts.name}) = ${String(options["service-account"]).toLowerCase()}`,
        isNull(serviceAccounts.removedAt),
      ),
    );
  if (!row) throw new NotFound();
  return { type: "service_account", id: row.id };
}

/** A role by name: the org's custom role, or a built-in one. */
async function roleId(db: CorePlatformDatabase, org: string, name: string): Promise<string> {
  const rows = await db
    .select({ id: roles.id, orgId: roles.orgId })
    .from(roles)
    .where(and(sql`lower(${roles.name}) = ${name.toLowerCase()}`, or(eq(roles.orgId, org), isNull(roles.orgId))));
  const row = rows.find((candidate) => candidate.orgId === org) ?? rows[0];
  if (!row) throw new NotFound();
  return row.id;
}

async function run(command: AuthzCommand, db: CorePlatformDatabase, context: AuthzCliContext): Promise<number> {
  const { options } = command;
  if (command.command.startsWith("authz backend-key")) {
    if (command.command.endsWith("create")) {
      const created = await createBackendCredential(db, { name: options.name as string });
      context.log(`Created backend credential ${created.id} (${created.name}).`);
      context.log(`Key, shown once: ${created.key}`);
    } else if (command.command.endsWith("list")) {
      for (const row of await listBackendCredentials(db)) {
        context.log(
          [
            row.id,
            row.name,
            row.prefix,
            row.createdAt.toISOString(),
            row.lastUsedAt?.toISOString() ?? "never used",
            row.revokedAt ? "revoked" : "active",
          ].join("\t"),
        );
      }
    } else {
      await revokeBackendCredential(db, { id: options.id as string });
      context.log(`Revoked backend credential ${options.id}.`);
    }
    return EXIT_CODES.ok;
  }

  const internals = operatorInternals(db);
  await ensureReady(internals);
  const org = await orgId(db, options.org as string);
  const actor: AdminActor = { kind: "operator", internals, orgId: org };

  if (command.command === "authz role assign") {
    const assignment = await assignRoleAs(actor, {
      roleId: await roleId(db, org, options.role as string),
      principal: await principal(db, org, options),
      appId: await appId(db, org, options.app),
    });
    context.log(
      `Assigned ${assignment.role.name} to ${assignment.principal.label}${assignment.app ? ` in App ${assignment.app.name}` : " for the whole org"} (${assignment.id}).`,
    );
    return EXIT_CODES.ok;
  }
  if (command.command === "authz role unassign") {
    const role = await roleId(db, org, options.role as string);
    const who = await principal(db, org, options);
    const app = await appId(db, org, options.app);
    const column =
      who.type === "user"
        ? roleAssignments.userId
        : who.type === "team"
          ? roleAssignments.teamId
          : roleAssignments.serviceAccountId;
    const [existing] = await db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.orgId, org),
          eq(roleAssignments.roleId, role),
          eq(column, who.id),
          app ? eq(roleAssignments.appId, app) : isNull(roleAssignments.appId),
        ),
      );
    if (!existing) throw new NotFound();
    await unassignRoleAs(actor, { id: existing.id });
    context.log(`Removed the assignment ${existing.id}.`);
    return EXIT_CODES.ok;
  }
  if (command.command === "authz role list") {
    const filter = {
      ...(options.user ? { principal: await principal(db, org, { user: options.user }) } : {}),
      ...(options.app ? { appId: (await appId(db, org, options.app)) as string } : {}),
    };
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof listAssignmentsAs>> = await listAssignmentsAs(actor, { ...filter, cursor });
      for (const item of page.items) {
        context.log(
          [
            item.role.name,
            `${item.principal.type}:${item.principal.label}`,
            item.app ? `App ${item.app.name}` : "whole org",
            item.id,
          ].join("\t"),
        );
      }
      cursor = page.next;
    } while (cursor);
    return EXIT_CODES.ok;
  }

  // authz policies show: the only place generated Cedar is shown (FR-028).
  const sets = await db
    .select()
    .from(permissionSets)
    .where(
      and(
        sql`lower(${permissionSets.name}) = ${String(options["permission-set"]).toLowerCase()}`,
        or(eq(permissionSets.orgId, org), isNull(permissionSets.orgId)),
      ),
    );
  const set = sets.find((candidate) => candidate.orgId === org) ?? sets[0];
  if (!set) throw new NotFound();
  const version = options.version ? Number(options.version) : set.currentVersion;
  const [row] = await db
    .select()
    .from(permissionSetVersions)
    .where(and(eq(permissionSetVersions.permissionSetId, set.id), eq(permissionSetVersions.version, version)));
  if (!row) throw new NotFound();
  const generated = await db
    .select()
    .from(policies)
    .where(eq(policies.permissionSetVersionId, row.id))
    .orderBy(asc(policies.ruleIndex));
  context.log(`// ${set.name}, version ${version} of ${set.currentVersion}${set.orgId ? "" : " (built-in)"}`);
  context.log(`// ${row.summary}`);
  for (const policy of generated) {
    context.log(`\n// Rule ${(policy.ruleIndex ?? 0) + 1}, policy ${policy.id}`);
    context.log(policyText(await keysOf(db), policy) ?? "// This policy's text doesn't decrypt for its record.");
  }
  return EXIT_CODES.ok;
}

export async function runAuthzCommand(command: AuthzCommand, context: AuthzCliContext): Promise<number> {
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

/** The seed's authorization part (FR-038, research R21): the platform's built-ins, and Org Owner for the demo admin. */
export async function seedAuthorization(db: CorePlatformDatabase): Promise<"assigned" | "present"> {
  const internals = operatorInternals(db);
  await ensureReady(internals);
  const [existing] = await db
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.orgId, DEMO.orgId),
        eq(roleAssignments.roleId, ORG_OWNER_ROLE()),
        eq(roleAssignments.userId, DEMO.userId),
        isNull(roleAssignments.appId),
      ),
    );
  if (existing) return "present";
  await assignRoleAs(
    { kind: "operator", internals, orgId: DEMO.orgId },
    { roleId: ORG_OWNER_ROLE(), principal: { type: "user", id: DEMO.userId }, appId: null },
  );
  return "assigned";
}

export { AUTHZ_USAGE };
