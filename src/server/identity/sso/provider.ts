/**
 * The `sso` sign-in provider: SAML and OIDC through `@better-auth/sso`, with each connection belonging to one org.
 * core-platform enforces sign-in requirements; this provider only says which connection signed a session in, refuses
 * sessions and accounts outside the connection's org, and tells core whether a session meets a requirement.
 *
 * - The plugin's own provider management and domain verification endpoints are off: the routes here manage connections
 *   and domains, authorized with Cedar.
 * - OIDC client secrets are stored encrypted. The plugin reads connections through a wrapped adapter that decrypts them;
 *   a connection whose secret can't be decrypted reads as unconfigured, so it signs nobody in.
 * - Connections and domains are sealed (docs/security.md). The wrapped adapter gives the plugin only a connection whose
 *   seal verifies, and the hooks below read domains the same way, so a connection or a verified domain written with SQL
 *   signs nobody in.
 * - A first sign-in joins the org through `services.memberships.join`: no roles, not managed, audited.
 */
import "server-only";

import { sso } from "@better-auth/sso";
import { and, eq, type SQL } from "drizzle-orm";

import { ssoProviders } from "../../../db/schema/sso";
import { emailDomain } from "../../auth/requirements";
import type { SignInProvider } from "../../extensions/types";
import { SSO_PROVIDER } from "../declaration";
import { verifiedDomains } from "../domains";
import { learnAuthAddress, services, settings, verifiedRows } from "../services";
import { readableOidcConfig } from "./connections";
import { refuseWeakSamlSignature } from "./saml-algorithms";
import { samlFlowPlugin } from "./saml-flow";

const SIGN_IN_PATH = "/sign-in/sso";

/** Plugin endpoints that manage connections and domains; the routes here do that instead. */
const DISABLED_PATHS = [
  "/sso/register",
  "/sso/update-provider",
  "/sso/delete-provider",
  "/sso/providers",
  "/sso/get-provider",
  "/sso/request-domain-verification",
  "/sso/verify-domain",
  // The shared callback restarts flows without a provider in the path; callbacks name their connection.
  "/sso/callback",
];

type HookContext = {
  path?: string;
  params?: Record<string, string>;
  context?: {
    internalAdapter?: {
      findUserById(id: string): Promise<{ id: string; email: string; emailVerified: boolean } | null>;
      updateUser(id: string, data: Record<string, unknown>): Promise<unknown>;
    };
  };
} | null;

/** The connection whose callback is running, if this is one. */
function callbackConnection(context: unknown): string | null {
  const { path, params } = (context as HookContext) ?? {};
  if (!path?.startsWith("/sso/")) return null;
  return params?.providerId ?? null;
}

/** A connection's org and the domains it was added for, or null. */
async function connection(providerId: string): Promise<{ orgId: string; domains: string[] } | null> {
  const [row] = await verifiedRows(
    ssoProviders,
    await services().db.select().from(ssoProviders).where(eq(ssoProviders.providerId, providerId)),
  );
  if (!row?.organizationId) return null;
  return { orgId: row.organizationId, domains: row.domain.split(",").filter(Boolean) };
}

/**
 * Whether a connection may sign this email in: its domain is one the connection was added for, and the org has proven
 * it owns it. The connection's own domains, not all of its org's: an org with one identity provider for its staff and
 * another for contractors mustn't let the contractors' provider sign in as staff.
 */
async function inConnectionDomain(providerId: string, email: string): Promise<boolean> {
  const found = await connection(providerId);
  if (!found) return false;
  const domain = emailDomain(email);
  return found.domains.includes(domain) && (await verifiedDomains(found.orgId)).has(domain);
}

type Adapter = {
  findOne(args: { model: string }): Promise<Record<string, unknown> | null>;
  findMany(args: { model: string; limit?: number }): Promise<Record<string, unknown>[]>;
  transaction?: (run: (transaction: Adapter) => Promise<unknown>) => Promise<unknown>;
};

/**
 * The connection as core-platform sealed it, in place of what the plugin's own read returned, which carries no seal.
 * The plugin then signs people in with exactly the record that was checked. Null for one that doesn't verify, such as
 * a connection written with SQL: to the plugin it doesn't exist.
 */
async function sealedConnection(row: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  if (!row) return null;
  let condition: SQL | undefined;
  if (typeof row.id === "string") condition = eq(ssoProviders.id, row.id);
  else if (typeof row.providerId === "string") condition = eq(ssoProviders.providerId, row.providerId);
  if (!condition) return null;
  const [stored] = await verifiedRows(ssoProviders, await services().db.select().from(ssoProviders).where(condition));
  if (!stored) return null;
  const { seal: _seal, ...fields } = stored;
  return { ...row, ...fields };
}

async function readable(found: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  const row = await sealedConnection(found);
  if (!row || typeof row.oidcConfig !== "string") return row;
  const config = await readableOidcConfig(row.oidcConfig);
  return { ...row, oidcConfig: config ? JSON.stringify(config) : null };
}

/**
 * The adapter, reading `ssoProvider` rows as core-platform sealed them, with their OIDC client secrets decrypted, and
 * so are the adapters its transactions hand out: the plugin reads the connection again inside its sign-in transaction.
 */
function decrypting(adapter: Adapter): Adapter {
  const { transaction } = adapter;
  return {
    ...adapter,
    findOne: async (args) => {
      const row = await adapter.findOne(args);
      return args.model === "ssoProvider" ? readable(row) : row;
    },
    findMany: async (args) => {
      const rows = await adapter.findMany(args);
      if (args.model !== "ssoProvider") return rows;
      return (await Promise.all(rows.map(readable))).filter((row): row is Record<string, unknown> => row !== null);
    },
    ...(transaction ? { transaction: (run) => transaction((inner) => run(decrypting(inner))) } : {}),
  };
}

/**
 * Learns the console's auth address when auth starts, for SAML connections' callback addresses; adds our
 * `trustedOrigins` to Better Auth's, so the SSO plugin calls an internal identity provider the installation trusts; and
 * wraps the adapter so the plugin reads connections with their OIDC client secrets decrypted.
 */
const secretsPlugin = {
  id: "core-platform-sso-secrets",
  init(context: { baseURL: string; adapter: Adapter }) {
    learnAuthAddress(context);
    const wrapped = decrypting(context.adapter);
    return {
      context: { adapter: wrapped },
      ...(settings.trustedOrigins.length > 0 ? { options: { trustedOrigins: [...settings.trustedOrigins] } } : {}),
    };
  },
};

const ssoPlugin = sso({
  // Only connections whose domains the org has proven it owns can sign people in.
  domainVerification: { enabled: true },
  organizationProvisioning: { disabled: true },
  provisionUserOnEveryLogin: true,
  provisionUser: async ({ user, provider }) => {
    const orgId = String((provider as { organizationId?: string }).organizationId ?? "");
    if (orgId) await services().memberships.join(orgId, String(user.id), { provider: SSO_PROVIDER });
  },
  // Deprecated algorithms the plugin sees are refused, not accepted with a warning. It doesn't look at the signature
  // inside a posted response, so `refuseWeakSamlSignature` below does.
  saml: { requireTimestamps: true, enableInResponseToValidation: true, algorithms: { onDeprecated: "reject" } },
});

/** The oldest connection of the org whose domains are verified: where its sign-in starts. */
async function firstConnection(orgId: string): Promise<string | null> {
  const [row] = await verifiedRows(
    ssoProviders,
    await services()
      .db.select()
      .from(ssoProviders)
      .where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.domainVerified, true)))
      .orderBy(ssoProviders.createdAt),
  );
  return row?.providerId ?? null;
}

export const ssoProvider: SignInProvider = {
  id: SSO_PROVIDER,
  option: { label: "Sign in with single sign-on", asks: "email", path: SIGN_IN_PATH },
  plugins: [secretsPlugin as never, samlFlowPlugin as never, ssoPlugin as never],
  disabledPaths: DISABLED_PATHS,
  before: [async (ctx) => refuseWeakSamlSignature(ctx.path, ctx.body)],

  // A first sign-in through a connection creates the account only for an email in the connection's verified domains.
  userCreate: async (user, context) => {
    const providerId = callbackConnection(context);
    if (!providerId) return undefined;
    if (!(await inConnectionDomain(providerId, String(user.email ?? "")))) return false;
    return undefined;
  },

  // A connection signs in only people from its own verified domains, never another connection's or another org's.
  sessionCreate: async (session, context) => {
    const providerId = callbackConnection(context);
    if (!providerId) return undefined;
    const adapter = (context as HookContext)?.context?.internalAdapter;
    const user = adapter ? await adapter.findUserById(String(session.userId)) : null;
    if (!user || !(await inConnectionDomain(providerId, user.email))) return false;
    // The identity provider vouches for the address, through Better Auth, inside its transaction.
    if (!user.emailVerified) await adapter?.updateUser(user.id, { emailVerified: true });
    return { providerId };
  },

  satisfies: async ({ sessionProviderId, requirement }) => {
    if (requirement.provider !== SSO_PROVIDER || !sessionProviderId) return false;
    // Through any connection of the requiring org: each one signs in only its own domains' people (sessionCreate).
    return (await connection(sessionProviderId))?.orgId === requirement.orgId;
  },

  providerUrlFor: async (orgId) => {
    const providerId = await firstConnection(orgId);
    return providerId ? `/sign-in?sso=${encodeURIComponent(providerId)}` : null;
  },
};
