/**
 * The operator CLI for authentication (FR-021, research R20). It needs direct database access, like
 * `core-platform migrate`, and calls the same server functions that feature 004's admin screens will use. It acts as
 * the installation: audit records have actor_type "system" and source "cli".
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { z } from "zod";

import type { CorePlatformDatabase } from "../db/migrate";
import { apiKeys } from "../db/schema/access";
import { orgs, users } from "../db/schema/identity";
import {
  type AdminContext,
  CorePlatformAdminError,
  createPersonalToken,
  listPersonalTokens,
  revokePersonalToken,
} from "../server/auth/admin";
import { liftRequirement, listRequirements } from "../server/auth/requirements";
import { trustedDatabase } from "../server/trust/database";
import { AUTH_USAGE } from "./auth-usage";
import { EXIT_CODES } from "./db-usage";

type Spec = { options: string[]; positional?: string };

/** The options a command was given. Required ones are checked by parseAuthArgs before it runs. */
type Options = Record<string, string>;

/** Every authentication command, its options, and the one positional argument some take. */
const COMMANDS: Record<string, Spec> = {
  "auth token create": { options: ["org", "user", "name", "expires"] },
  "auth token list": { options: ["user"] },
  "auth token revoke": { options: ["id"] },
  "signin requirements list": { options: ["org", "json?"] },
  "signin requirements remove": { options: ["org", "domain", "yes?"] },
};

export type AuthCommand = {
  command: string;
  options: Options;
  positional?: string;
  flags: Set<string>;
  databaseUrl: string;
  baseUrl?: string;
};

export function parseAuthArgs(
  args: string[],
  env: Record<string, string | undefined>,
): AuthCommand | { error: string } {
  const name = Object.keys(COMMANDS).find(
    (candidate) => args.slice(0, candidate.split(" ").length).join(" ") === candidate,
  );
  if (!name) return { error: `Unknown command: ${args.join(" ")}` };
  const spec = COMMANDS[name] as Spec;
  const rest = args.slice(name.split(" ").length);
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  let positional: string | undefined;
  let databaseUrl = env.DATABASE_URL;
  let baseUrl = env.CORE_PLATFORM_BASE_URL;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    const value = rest[index + 1];
    if (arg === "--database-url" || arg === "--base-url") {
      if (!value) return { error: `${arg} needs a value` };
      if (arg === "--database-url") databaseUrl = value;
      else baseUrl = value;
      index++;
    } else if (arg.startsWith("--")) {
      const option = arg.slice(2);
      if (spec.options.includes(option)) {
        if (!value || value.startsWith("--")) return { error: `${arg} needs a value` };
        options[option] = value;
        index++;
      } else if (spec.options.includes(`${option}?`)) flags.add(option);
      else return { error: `Unknown option: ${arg}` };
    } else if (spec.positional && positional === undefined) {
      positional = arg;
    } else {
      return { error: `Unexpected argument: ${arg}` };
    }
  }
  for (const option of spec.options.filter((candidate) => !candidate.endsWith("?"))) {
    if (!options[option]) return { error: `${name} needs --${option}` };
  }
  if (spec.positional && !positional) return { error: `${name} needs a ${spec.positional}` };
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command: name, options, positional, flags, databaseUrl, baseUrl };
}

export type AuthCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: a database to use instead of connecting to the command's URL. */
  db?: CorePlatformDatabase;
};

async function orgBySlug(db: CorePlatformDatabase, slug: string) {
  const [org] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.slug, slug), isNull(orgs.removedAt)));
  return org;
}

/** An org by slug or id, for the sign-in requirement commands (contracts/cli.md of feature 012). */
async function orgBySlugOrId(db: CorePlatformDatabase, value: string) {
  const bySlug = await orgBySlug(db, value);
  if (bySlug || !z.uuid().safeParse(value).success) return bySlug;
  const [org] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.id, value), isNull(orgs.removedAt)));
  return org;
}

async function userByEmail(db: CorePlatformDatabase, email: string) {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`, isNull(users.removedAt)));
  return user;
}

class NotFound extends Error {}

const isUuid = (value: string | undefined) => z.uuid().safeParse(value).success;

async function run(command: AuthCommand, admin: AdminContext, context: AuthCliContext): Promise<number> {
  const { db } = admin;
  const { options } = command;
  switch (command.command) {
    case "auth token create": {
      const days = Number(options.expires);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        context.error("--expires needs a whole number of days from 1 to 365");
        return EXIT_CODES.usage;
      }
      const org = await orgBySlug(db, options.org);
      const user = await userByEmail(db, options.user);
      if (!org || !user) throw new NotFound();
      const { id, token } = await createPersonalToken(admin, {
        userId: user.id,
        orgId: org.id,
        name: options.name,
        expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
        viaSsoSession: false,
      });
      context.log(`Created personal token ${id}. It's shown only once:\n${token}`);
      return EXIT_CODES.ok;
    }
    case "auth token list": {
      const user = await userByEmail(db, options.user);
      if (!user) throw new NotFound();
      const tokens = await listPersonalTokens(admin, { userId: user.id });
      if (tokens.length === 0) context.log("No personal tokens.");
      for (const token of tokens) {
        let status = "active";
        if (token.revokedAt) status = "revoked";
        else if (token.expiresAt && token.expiresAt < new Date()) status = "expired";
        context.log(
          [token.id, token.prefix, status, token.name, `expires ${token.expiresAt?.toISOString() ?? "never"}`].join(
            "  ",
          ),
        );
      }
      return EXIT_CODES.ok;
    }
    case "auth token revoke": {
      if (!isUuid(options.id)) throw new NotFound();
      const [token] = await db
        .select({ userId: apiKeys.userId })
        .from(apiKeys)
        .where(and(eq(apiKeys.id, options.id), sql`${apiKeys.userId} is not null`));
      if (!token?.userId) throw new NotFound();
      await revokePersonalToken(admin, { id: options.id, userId: token.userId });
      context.log(`Revoked personal token ${options.id}.`);
      return EXIT_CODES.ok;
    }
  }
  if (command.command.startsWith("signin ")) return runSignIn(command, admin, context);
  context.error(AUTH_USAGE);
  return EXIT_CODES.usage;
}

/**
 * Sign-in requirements whose provider is gone can only be lifted here (feature 012, FR-012a). Lifting one is audited
 * as the operator CLI, a `system` actor.
 */
async function runSignIn(command: AuthCommand, admin: AdminContext, context: AuthCliContext): Promise<number> {
  const { options } = command;
  const org = await orgBySlugOrId(admin.db, options.org);
  if (!org) throw new NotFound();
  if (command.command === "signin requirements list") {
    const requirements = await listRequirements(admin.db, org.id);
    if (command.flags.has("json")) {
      context.log(
        JSON.stringify(
          requirements.map((requirement) => ({
            domain: requirement.domain,
            provider: requirement.provider,
            setBy: requirement.setBy,
            setAt: requirement.setAt.toISOString(),
          })),
        ),
      );
      return EXIT_CODES.ok;
    }
    if (requirements.length === 0) context.log("No sign-in requirements.");
    for (const requirement of requirements) {
      context.log(
        [requirement.domain, requirement.provider, requirement.setBy ?? "-", requirement.setAt.toISOString()].join(
          "  ",
        ),
      );
    }
    return EXIT_CODES.ok;
  }
  const domain = options.domain.trim().toLowerCase();
  if (!command.flags.has("yes")) {
    context.error(
      `Lifting the requirement lets people in ${domain} sign in with a password again. Pass --yes to lift it.`,
    );
    return EXIT_CODES.usage;
  }
  const lifted = await liftRequirement(admin.db, {
    orgId: org.id,
    domain,
    actor: { type: "system", label: "operator CLI" },
    source: "cli",
  });
  if (!lifted) {
    context.error(`No requirement for ${domain} in ${options.org}`);
    return EXIT_CODES.notFound;
  }
  context.log(`Lifted the sign-in requirement for ${domain}.`);
  return EXIT_CODES.ok;
}

export async function runAuthCommand(command: AuthCommand, context: AuthCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? trustedDatabase(drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  const admin: AdminContext = {
    db,
    baseURL: (command.baseUrl ?? "").replace(/\/$/, ""),
    source: "cli",
    actor: { type: "system", label: "core-platform CLI" },
  };
  try {
    return await run(command, admin, context);
  } catch (error) {
    if (error instanceof NotFound || (error instanceof CorePlatformAdminError && error.code === "not-found")) {
      context.error("Not found.");
      return EXIT_CODES.notFound;
    }
    if (error instanceof CorePlatformAdminError) {
      context.error(error.message);
      return error.code === "sso-required" ? EXIT_CODES.refused : EXIT_CODES.usage;
    }
    context.error(error instanceof Error ? error.message : String(error));
    return EXIT_CODES.failed;
  } finally {
    await pool?.end();
  }
}
