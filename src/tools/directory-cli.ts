/**
 * The operator CLI for orgs and Apps (005 research R9, R16; contracts/screens-cli.md). It needs direct database
 * access and acts as the installation: it creates orgs whatever the console allows, restores deleted orgs, records
 * finalized deletions and expired invitations, and turns modules on in Apps created before feature 005.
 */

import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { apps } from "../db/schema/apps";
import { orgs, users } from "../db/schema/identity";
import { installationSettings } from "../db/schema/keys";
import { moduleRegistry } from "../db/schema/modules";
import { DEMO } from "../db/seed";
import { CorePlatformAdminError } from "../server/auth/admin";
import { ensureReady } from "../server/authz/access";
import { ORG_OWNER_ROLE } from "../server/authz/grants";
import { recordChange } from "../server/directory/common";
import { insertInvitation, recordExpiries } from "../server/directory/invitations";
import { finalizeDeletions, insertOrg } from "../server/directory/orgs";
import { trustKeysFromEnv } from "../server/license/keys";
import { orgLicensing } from "../server/license/org-licensing";
import { lockModule } from "../server/license/seats";
import { trustedDatabase } from "../server/trust/database";
import { operatorInternals } from "./authz-cli";
import { EXIT_CODES } from "./db-usage";

type Spec = { options: string[]; flags?: string[] };

const COMMANDS: Record<string, Spec> = {
  "org create": { options: ["name", "slug", "owner", "base-url?"] },
  "org restore": { options: ["slug?", "id?"] },
  "org housekeeping": { options: [] },
  "org status": { options: [] },
  "apps enable-module": { options: ["module", "org?", "app?"], flags: ["all-orgs", "all-apps"] },
};

export type DirectoryCommand = {
  command: string;
  options: Record<string, string>;
  flags: Set<string>;
  databaseUrl: string;
};

export function parseDirectoryArgs(
  args: string[],
  env: Record<string, string | undefined>,
): DirectoryCommand | { error: string } {
  const name = Object.keys(COMMANDS).find((candidate) => args.slice(0, 2).join(" ") === candidate);
  if (!name) return { error: `Unknown command: ${args.join(" ")}` };
  const spec = COMMANDS[name] as Spec;
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  let databaseUrl = env.DATABASE_URL;
  const rest = args.slice(2);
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
  if (name === "org restore" && Boolean(options.slug) === Boolean(options.id)) {
    return { error: "org restore needs exactly one of --slug and --id" };
  }
  if (name === "apps enable-module") {
    if (Boolean(options.org) === flags.has("all-orgs")) return { error: "Pass exactly one of --org and --all-orgs" };
    if (Boolean(options.app) === flags.has("all-apps")) return { error: "Pass exactly one of --app and --all-apps" };
    if (options.app && !options.org) return { error: "--app needs --org" };
  }
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, flags, databaseUrl };
}

export type DirectoryCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  db?: CorePlatformDatabase;
  env?: Record<string, string | undefined>;
};

class NotFound extends Error {}
const CLI = { type: "system" as const, label: "core-platform CLI" };

/** The mode the installation's console last started in (feature 013, research R1), and its orgs that aren't removed. */
async function installationOrgs(db: CorePlatformDatabase): Promise<{ mode: string | null; count: number }> {
  const [settings] = await db.select({ mode: installationSettings.orgMode }).from(installationSettings).limit(1);
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(orgs).where(isNull(orgs.removedAt));
  return { mode: settings?.mode ?? null, count: row?.count ?? 0 };
}

async function run(command: DirectoryCommand, db: CorePlatformDatabase, context: DirectoryCliContext): Promise<number> {
  const { options } = command;
  if (command.command === "org status") {
    const { mode, count } = await installationOrgs(db);
    context.log(`orgs: ${mode ?? "unknown"}`);
    context.log(`${count} org${count === 1 ? "" : "s"}`);
    return EXIT_CODES.ok;
  }
  if (command.command === "org create") {
    // Feature 013 (FR-005): a single-org installation has its one org. Before any console has started, the mode isn't
    // recorded, so only the first org is allowed then.
    const { mode, count } = await installationOrgs(db);
    if (count > 0 && mode !== "multi") {
      context.error(
        mode === "single"
          ? "This is a single-org installation, and it has its org."
          : "No console has started yet, so the installation's mode isn't recorded; only its first org can be created now.",
      );
      return EXIT_CODES.usage;
    }
    const internals = operatorInternals(db);
    await ensureReady(internals);
    const email = String(options.owner).trim().toLowerCase();
    const [owner] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.removedAt)));
    const result = await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      const orgId = await insertOrg(t, internals, {
        name: String(options.name),
        slug: String(options.slug),
        ownerId: owner?.id ?? null,
        createdBy: null,
        actor: CLI,
        source: "cli",
      });
      if (owner) return { orgId, link: null };
      const invitation = await insertInvitation(t, {
        orgId,
        email,
        invitedBy: null,
        sourceAppId: null,
        roles: [{ roleId: ORG_OWNER_ROLE(), appId: null }],
        message: null,
        actor: CLI,
        source: "cli",
      });
      return { orgId, link: `/invite/${encodeURIComponent(invitation.token)}` };
    });
    context.log(`Created org ${options.slug} (${result.orgId}).`);
    if (result.link) {
      const base = options["base-url"];
      context.log(`${email} has no account yet. Send them this Org Owner invitation link; it works once, for 7 days:`);
      context.log(base ? new URL(result.link, base).toString() : `<your console's address>${result.link}`);
    } else {
      context.log(`${email} is its Org Owner.`);
    }
    return EXIT_CODES.ok;
  }
  if (command.command === "org restore") {
    const [org] = await db
      .select({ id: orgs.id, slug: orgs.slug })
      .from(orgs)
      .where(
        and(options.id ? eq(orgs.id, options.id) : eq(orgs.slug, String(options.slug)), isNotNull(orgs.removedAt)),
      );
    if (!org) throw new NotFound();
    const [clash] = await db
      .select({ id: orgs.id })
      .from(orgs)
      .where(and(eq(orgs.slug, org.slug), isNull(orgs.removedAt)));
    if (clash) {
      context.error(`Another org now uses the address ${org.slug}. Change its address first.`);
      return EXIT_CODES.refused;
    }
    await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      await t.update(orgs).set({ removedAt: null, restorableUntil: null, removedBy: null }).where(eq(orgs.id, org.id));
      await recordChange(t, {
        action: "platform:org:restored",
        orgId: org.id,
        actor: CLI,
        source: "cli",
        resourceType: "platform::Org",
        resourceId: org.id,
      });
    });
    context.log(`Restored org ${org.slug}.`);
    return EXIT_CODES.ok;
  }
  if (command.command === "org housekeeping") {
    const finalized = await finalizeDeletions(db);
    const expired = await recordExpiries(db);
    context.log(`Recorded ${finalized} finalized deletion(s) and ${expired} expired invitation(s).`);
    return EXIT_CODES.ok;
  }
  // apps enable-module
  const moduleId = String(options.module);
  const [known] = await db
    .select({ id: moduleRegistry.id })
    .from(moduleRegistry)
    .where(eq(moduleRegistry.moduleId, moduleId));
  if (!known) {
    context.error(`No module called ${moduleId} is installed. Run your console's built-in sync first.`);
    return EXIT_CODES.notFound;
  }
  let orgId: string | undefined;
  if (options.org) {
    const [org] = await db
      .select({ id: orgs.id })
      .from(orgs)
      .where(and(eq(orgs.slug, options.org), isNull(orgs.removedAt)));
    if (!org) throw new NotFound();
    orgId = org.id;
  }
  const limited = { skipped: 0 };
  const changed = await enableModule(db, moduleId, { orgId, appSlug: options.app }, limited);
  if (options.app && changed === 0) {
    const [exists] = await db
      .select({ id: apps.id })
      .from(apps)
      .where(and(eq(apps.orgId, orgId as string), eq(apps.slug, options.app), isNull(apps.removedAt)));
    if (!exists) throw new NotFound();
  }
  context.log(`Turned ${moduleId} on in ${changed} App(s).`);
  if (limited.skipped > 0) {
    context.error(
      `Skipped ${limited.skipped} App(s): ${moduleId} is at its license's App limit there, or read-only until renewed.`,
    );
    return EXIT_CODES.refused;
  }
  return EXIT_CODES.ok;
}

/**
 * Adds a module to Apps' enabled modules, keeping their settings (research R9). Returns how many Apps changed.
 *
 * Feature 009 (research R9): it applies a paid module's App limit, from the org's derived entitlements, under the same
 * advisory lock as the console. Apps past the limit, and every App while the module is read-only, are skipped and counted in `skipped`. The CLI has no module
 * definitions, so it can't tell which modules are paid without a limit; the authorization gate stays the backstop.
 */
export async function enableModule(
  db: CorePlatformDatabase,
  moduleId: string,
  scope: { orgId?: string | undefined; appSlug?: string | undefined; appId?: string | undefined },
  result: { skipped: number } = { skipped: 0 },
): Promise<number> {
  const candidates = await db
    .select({ id: apps.id, orgId: apps.orgId })
    .from(apps)
    .where(
      and(
        isNull(apps.removedAt),
        sql`not ${apps.enabledModules} ? ${moduleId}`,
        scope.orgId ? eq(apps.orgId, scope.orgId) : undefined,
        scope.appSlug ? eq(apps.slug, scope.appSlug) : undefined,
        scope.appId ? eq(apps.id, scope.appId) : undefined,
      ),
    )
    .orderBy(apps.createdAt, apps.id);
  const byOrg = new Map<string, string[]>();
  for (const app of candidates) byOrg.set(app.orgId, [...(byOrg.get(app.orgId) ?? []), app.id]);
  let total = 0;
  for (const [orgId, appIds] of byOrg) {
    total += await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      await lockModule(t, orgId, moduleId);
      const derived = (await orgLicensing(t, orgId)).modules.get(moduleId);
      // A read-only paid module isn't turned on in more Apps, as in the console (FR-033).
      if (derived?.stage === "read-only") {
        result.skipped += appIds.length;
        return 0;
      }
      const limit = derived?.limits.apps;
      let allowed = appIds;
      if (limit !== undefined) {
        const using = await t
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt), sql`${apps.enabledModules} ? ${moduleId}`));
        allowed = appIds.slice(0, Math.max(0, limit - using.length));
        result.skipped += appIds.length - allowed.length;
      }
      if (allowed.length === 0) return 0;
      const changed = await t
        .update(apps)
        .set({
          enabledModules: sql`(select coalesce(jsonb_agg(distinct m order by m), '[]'::jsonb)
      from jsonb_array_elements_text(${apps.enabledModules} || ${JSON.stringify([moduleId])}::jsonb) m)`,
        })
        .where(and(inArray(apps.id, allowed), sql`not ${apps.enabledModules} ? ${moduleId}`))
        .returning({ id: apps.id, orgId: apps.orgId });
      for (const app of changed) {
        await recordChange(t, {
          action: "platform:app:module-enabled",
          orgId: app.orgId,
          appId: app.id,
          actor: CLI,
          source: "cli",
          resourceType: "platform::App",
          resourceId: app.id,
          details: { module: moduleId },
        });
      }
      return changed.length;
    });
  }
  return total;
}

/** The seed's directory part (005 task T053): every installed module on in the demo App. */
export async function seedModules(db: CorePlatformDatabase): Promise<number> {
  let total = 0;
  for (const { moduleId } of await db.select({ moduleId: moduleRegistry.moduleId }).from(moduleRegistry)) {
    if (moduleId === "platform") continue;
    total += await enableModule(db, moduleId, { appId: DEMO.appId });
  }
  return total;
}

export async function runDirectoryCommand(command: DirectoryCommand, context: DirectoryCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? trustedDatabase(drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  try {
    // The product's license public keys, which a console gets from createConsole.
    trustKeysFromEnv(context.env ?? process.env);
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
