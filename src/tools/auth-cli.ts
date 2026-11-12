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
  addOrgDomain,
  addSsoProvider,
  CorePlatformAdminError,
  createPersonalToken,
  createScimToken,
  listPersonalTokens,
  listScimTokens,
  listSsoProviders,
  removeOrgDomain,
  removeSsoProvider,
  revokePersonalToken,
  revokeScimToken,
  setSsoRequired,
  verifyOrgDomain,
} from "../server/auth/admin";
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
  "sso domain add": { options: ["org"], positional: "domain" },
  "sso domain verify": { options: ["org"], positional: "domain" },
  "sso domain require": { options: ["org", "off?"], positional: "domain" },
  "sso domain remove": { options: ["org"], positional: "domain" },
  "sso provider add-oidc": { options: ["org", "id", "issuer", "client-id", "client-secret", "domain"] },
  "sso provider add-saml": { options: ["org", "id", "metadata", "domain"] },
  "sso provider list": { options: ["org"] },
  "sso provider remove": { options: ["org", "id"] },
  "scim token create": { options: ["org", "name"] },
  "scim token list": { options: ["org"] },
  "scim token revoke": { options: ["org", "id"] },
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
  if (command.command.startsWith("sso ")) return runSso(command, admin, context);
  if (command.command.startsWith("scim ")) return runScim(command, admin, context);
  context.error(AUTH_USAGE);
  return EXIT_CODES.usage;
}

async function runScim(command: AuthCommand, admin: AdminContext, context: AuthCliContext): Promise<number> {
  const { options } = command;
  const org = await orgBySlug(admin.db, options.org);
  if (!org) throw new NotFound();
  switch (command.command) {
    case "scim token create": {
      const { id, token, baseUrl } = await createScimToken(admin, { orgId: org.id, name: options.name });
      context.log(`Created SCIM token ${id}. Give your identity provider these; the token is shown only once:`);
      context.log(`  Base URL: ${baseUrl}`);
      context.log(`  Token:    ${token}`);
      return EXIT_CODES.ok;
    }
    case "scim token list": {
      const tokens = await listScimTokens(admin, { orgId: org.id });
      if (tokens.length === 0) context.log("No SCIM tokens.");
      for (const token of tokens) {
        const used = token.lastUsedAt ? `last used ${token.lastUsedAt.toISOString()}` : "never used";
        context.log([token.id, token.prefix, token.revokedAt ? "revoked" : "active", token.name, used].join("  "));
      }
      return EXIT_CODES.ok;
    }
    case "scim token revoke": {
      if (!isUuid(options.id)) throw new NotFound();
      await revokeScimToken(admin, { orgId: org.id, id: options.id });
      context.log(`Revoked SCIM token ${options.id}.`);
      return EXIT_CODES.ok;
    }
  }
  context.error(AUTH_USAGE);
  return EXIT_CODES.usage;
}

/** Reads SAML metadata from a file or an https URL. */
async function readMetadata(source: string): Promise<string> {
  if (/^https:\/\//.test(source)) {
    const response = await fetch(source);
    if (!response.ok) throw new CorePlatformAdminError("invalid", `Couldn't fetch ${source}: HTTP ${response.status}`);
    return response.text();
  }
  const { readFile } = await import("node:fs/promises");
  return readFile(source, "utf8").catch(() => {
    throw new CorePlatformAdminError("invalid", `Couldn't read ${source}`);
  });
}

async function runSso(command: AuthCommand, admin: AdminContext, context: AuthCliContext): Promise<number> {
  const { options } = command;
  const org = await orgBySlug(admin.db, options.org);
  if (!org) throw new NotFound();
  const orgId = org.id;
  const domain = command.positional ?? "";
  // Only the provider commands take --domain.
  const domains = ("domain" in options ? options.domain : "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  switch (command.command) {
    case "sso domain add": {
      const record = await addOrgDomain(admin, { orgId, domain });
      context.log(
        `Create this DNS TXT record, then run: core-platform sso domain verify --org ${options.org} ${domain}`,
      );
      context.log(`  Name:  ${record.txtName}`);
      context.log(`  Value: ${record.txtValue}`);
      return EXIT_CODES.ok;
    }
    case "sso domain verify": {
      if ((await verifyOrgDomain(admin, { orgId, domain })) === "verified") {
        context.log(`${domain} is verified.`);
        return EXIT_CODES.ok;
      }
      context.error(`The TXT record for ${domain} wasn't found yet. DNS changes can take a while; try again later.`);
      return EXIT_CODES.failed;
    }
    case "sso domain require": {
      const required = !command.flags.has("off");
      await setSsoRequired(admin, { orgId, domain, required });
      context.log(required ? `SSO is now required for ${domain}.` : `SSO is no longer required for ${domain}.`);
      return EXIT_CODES.ok;
    }
    case "sso domain remove": {
      const result = await removeOrgDomain(admin, { orgId, domain });
      if (result === "not-found") throw new NotFound();
      if (result === "in-use") {
        context.error(`${domain} is used by an SSO connection. Remove the connection first.`);
        return EXIT_CODES.refused;
      }
      context.log(`Removed ${domain}.`);
      return EXIT_CODES.ok;
    }
    case "sso provider add-oidc": {
      await addSsoProvider(admin, {
        orgId,
        providerId: options.id,
        domains,
        oidc: { issuer: options.issuer, clientId: options["client-id"], clientSecret: options["client-secret"] },
      });
      context.log(
        `Added the OIDC connection ${options.id}. Its redirect URI is ${admin.baseURL}/api/auth/sso/callback/${options.id}`,
      );
      return EXIT_CODES.ok;
    }
    case "sso provider add-saml": {
      await addSsoProvider(admin, {
        orgId,
        providerId: options.id,
        domains,
        saml: { metadata: await readMetadata(options.metadata) },
      });
      context.log(`Added the SAML connection ${options.id}.`);
      context.log(`  ACS URL:   ${admin.baseURL}/api/auth/sso/saml2/sp/acs/${options.id}`);
      context.log(`  Entity ID: ${admin.baseURL}/api/auth/sso/saml2/sp/metadata?providerId=${options.id}`);
      return EXIT_CODES.ok;
    }
    case "sso provider list": {
      const providers = await listSsoProviders(admin, { orgId });
      if (providers.length === 0) context.log("No SSO connections.");
      for (const provider of providers) {
        context.log(
          [
            provider.providerId,
            provider.protocol,
            provider.issuer,
            provider.domains.join(","),
            provider.domainVerified ? "verified" : "domain not verified",
          ].join("  "),
        );
      }
      return EXIT_CODES.ok;
    }
    case "sso provider remove": {
      await removeSsoProvider(admin, { orgId, providerId: options.id });
      context.log(`Removed the SSO connection ${options.id}.`);
      return EXIT_CODES.ok;
    }
  }
  context.error(AUTH_USAGE);
  return EXIT_CODES.usage;
}

export async function runAuthCommand(command: AuthCommand, context: AuthCliContext): Promise<number> {
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = context.db ?? (drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase);
  if ((command.command.startsWith("sso provider add") || command.command === "scim token create") && !command.baseUrl) {
    context.error("This command needs --base-url or CORE_PLATFORM_BASE_URL: the installation's URL.");
    return EXIT_CODES.usage;
  }
  const admin: AdminContext = {
    db,
    baseURL: (command.baseUrl ?? "").replace(/\/$/, ""),
    source: "cli",
    actor: { type: "system", label: "core-platform CLI" },
    // As the console's: an internal identity provider's origin, which isn't a public https address.
    trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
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
      return error.code === "sso-required" || error.code === "taken" ? EXIT_CODES.refused : EXIT_CODES.usage;
    }
    context.error(error instanceof Error ? error.message : String(error));
    return EXIT_CODES.failed;
  } finally {
    await pool?.end();
  }
}
