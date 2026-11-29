/**
 * The operator CLI for licensing (feature 009, research R11, contracts/server.md "CLI"): the installation's license
 * key (FR-006), and billing grants for operators and billing scripts. It needs direct database access and acts as the
 * installation, with the actor `system` and source `cli`. Module ids are checked against `module_registry`, because
 * the CLI has no module definitions. A key's text is never printed.
 */

import { and, eq, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { orgs } from "../db/schema/identity";
import { licenses } from "../db/schema/license";
import { moduleRegistry } from "../db/schema/modules";
import { CorePlatformAdminError } from "../server/auth/admin";
import { grantEntitlement, listGrants, revokeEntitlement } from "../server/license/grants";
import { trustKeysFromEnv } from "../server/license/keys";
import { CLI_ACTOR, installInstallationKey, removeInstallationKey } from "../server/license/keys-store";
import { installationIdOf, verifiedKeys } from "../server/license/org-licensing";
import { trustedDatabase } from "../server/trust/database";
import { EXIT_CODES } from "./db-usage";
import { readFileSync } from "node:fs";

type Spec = { options: string[] };

const COMMANDS: Record<string, Spec> = {
  "license show": { options: [] },
  "license install": { options: ["file"] },
  "license remove": { options: [] },
  "entitlements list": { options: ["org?"] },
  "entitlements grant": {
    options: ["org", "module", "seats?", "apps?", "ends?", "grace-days?", "read-only-days?"],
  },
  "entitlements revoke": { options: ["org", "module"] },
};

const INTEGER = /^\d+$/;

export type LicenseCommand = { command: string; options: Record<string, string>; databaseUrl: string };

export function parseLicenseArgs(
  args: string[],
  env: Record<string, string | undefined>,
): LicenseCommand | { error: string } {
  const name = Object.keys(COMMANDS).find((candidate) => args.slice(0, 2).join(" ") === candidate);
  if (!name) return { error: `Unknown command: ${args.join(" ")}` };
  const spec = COMMANDS[name] as Spec;
  const options: Record<string, string> = {};
  let databaseUrl = env.DATABASE_URL;
  const rest = args.slice(2);
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (!arg.startsWith("--")) return { error: `Unexpected argument: ${arg}` };
    const option = arg.slice(2);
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
  for (const option of ["seats", "apps", "grace-days", "read-only-days"]) {
    if (options[option] !== undefined && !INTEGER.test(options[option] as string))
      return { error: `--${option} must be a whole number` };
  }
  if (options.ends !== undefined && Number.isNaN(Date.parse(options.ends)))
    return { error: "--ends must be a date, such as 2027-12-31" };
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, databaseUrl };
}

export type LicenseCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  db?: CorePlatformDatabase;
  env?: Record<string, string | undefined>;
};

class NotFound extends Error {}
const NO_ORG = "00000000-0000-0000-0000-000000000000";

const day = (date: Date) => date.toISOString().slice(0, 10);

async function orgByIdOrSlug(db: CorePlatformDatabase, value: string) {
  const uuid = /^[0-9a-f-]{36}$/i.test(value);
  const [org] = await db
    .select({ id: orgs.id, slug: orgs.slug })
    .from(orgs)
    .where(and(uuid ? or(eq(orgs.id, value), eq(orgs.slug, value)) : eq(orgs.slug, value), isNull(orgs.removedAt)));
  if (!org) throw new NotFound();
  return org;
}

async function run(command: LicenseCommand, db: CorePlatformDatabase, context: LicenseCliContext): Promise<number> {
  const { options } = command;
  switch (command.command) {
    case "license show": {
      context.log(`Installation id: ${await installationIdOf(db)}`);
      const rows = await db
        .select({
          orgId: licenses.orgId,
          slug: orgs.slug,
          licenseId: licenses.licenseId,
          customer: licenses.customer,
          edition: licenses.edition,
          endsAt: licenses.endsAt,
        })
        .from(licenses)
        .leftJoin(orgs, eq(orgs.id, licenses.orgId));
      if (rows.length === 0) context.log("No license keys.");
      // The installation key verified as any org would see it: no org's key is read for this.
      const installationProblem = (await verifiedKeys(db, NO_ORG)).keys.find(
        (key) => key.scope === "installation",
      )?.invalid;
      for (const row of rows.sort((a, b) => Number(b.orgId === null) - Number(a.orgId === null))) {
        const where = row.orgId === null ? "Installation key" : `Org ${row.slug ?? row.orgId}`;
        const status = row.orgId === null ? installationProblem : null;
        context.log(
          `${where}: ${row.licenseId}, ${row.customer}, ${row.edition}, ends ${day(row.endsAt)}${status ? ` (invalid: ${status})` : ""}`,
        );
      }
      return EXIT_CODES.ok;
    }
    case "license install": {
      let token: string;
      try {
        token = readFileSync(String(options.file), "utf8");
      } catch {
        context.error(`Could not read ${options.file}`);
        return EXIT_CODES.usage;
      }
      const { outcome, license } = await installInstallationKey(db, token);
      context.log(
        `${outcome === "added" ? "Installed" : "Replaced"} the installation key: ${license.licenseId}, ${license.customer}, ends ${day(license.endsAt)}.`,
      );
      return EXIT_CODES.ok;
    }
    case "license remove": {
      if (!(await removeInstallationKey(db))) throw new NotFound();
      context.log("Removed the installation key.");
      return EXIT_CODES.ok;
    }
    case "entitlements list": {
      const org = options.org ? await orgByIdOrSlug(db, options.org) : null;
      const grants = await listGrants(db, org ? { orgId: org.id } : {});
      if (grants.length === 0) context.log("No grants.");
      for (const grant of grants) {
        const limits = [
          grant.limits.seats !== undefined ? `${grant.limits.seats} seats` : null,
          grant.limits.apps !== undefined ? `${grant.limits.apps} Apps` : null,
        ].filter(Boolean);
        context.log(
          `${grant.orgId} ${grant.moduleId}: ${limits.join(", ") || "unlimited"}, ${grant.endsAt ? `ends ${day(grant.endsAt)}` : "no end"}`,
        );
      }
      return EXIT_CODES.ok;
    }
    case "entitlements grant": {
      const org = await orgByIdOrSlug(db, String(options.org));
      const number = (name: string) => (options[name] === undefined ? undefined : Number(options[name]));
      const seats = number("seats");
      const apps = number("apps");
      const { outcome } = await grantEntitlement(
        db,
        {
          orgId: org.id,
          moduleId: String(options.module),
          limits: { ...(seats !== undefined ? { seats } : {}), ...(apps !== undefined ? { apps } : {}) },
          endsAt: options.ends ? new Date(options.ends) : null,
          graceDays: number("grace-days") ?? null,
          readOnlyDays: number("read-only-days") ?? null,
        },
        {
          actor: CLI_ACTOR,
          source: "cli",
          knownModule: async (moduleId) =>
            (
              await db
                .select({ id: moduleRegistry.id })
                .from(moduleRegistry)
                .where(eq(moduleRegistry.moduleId, moduleId))
            ).length > 0,
        },
      );
      context.log(
        outcome === "unchanged"
          ? `${org.slug} already has this grant for ${options.module}.`
          : `${outcome === "granted" ? "Granted" : "Changed the grant of"} ${options.module} for ${org.slug}.`,
      );
      return EXIT_CODES.ok;
    }
    default: {
      const org = await orgByIdOrSlug(db, String(options.org));
      const { revoked } = await revokeEntitlement(
        db,
        { orgId: org.id, moduleId: String(options.module) },
        { actor: CLI_ACTOR, source: "cli" },
      );
      if (!revoked) throw new NotFound();
      context.log(`Revoked ${options.module} for ${org.slug}.`);
      return EXIT_CODES.ok;
    }
  }
}

export async function runLicenseCommand(command: LicenseCommand, context: LicenseCliContext): Promise<number> {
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
      // A refused license key is refused; other invalid input is a usage problem.
      return error.code === "invalid" && !error.detail?.reason ? EXIT_CODES.usage : EXIT_CODES.refused;
    }
    context.error(error instanceof Error ? error.message : String(error));
    return EXIT_CODES.failed;
  } finally {
    await pool?.end();
  }
}
