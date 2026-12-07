/**
 * An org's single sign-on connections: OIDC, with its endpoints read from the discovery document when it's added, or
 * SAML from the identity provider's metadata. OIDC client secrets are stored encrypted through `services.secrets` and
 * never returned. Changes that would leave a domain that requires single sign-on with no connection are refused with
 * `lockout`.
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { PROVIDER_ID_PATTERN, ssoProviders } from "../../../db/schema/sso";
import { browserAddressProblem, fetchOutboundJson, outboundAddressProblem } from "../../auth/outbound";
import type { ExtensionActor } from "../../extensions/types";
import { parseDomain, postgresCode, requiredDomains, verifiedDomains } from "../domains";
import { RouteError } from "../route-error";
import { authBaseURL, services, settings } from "../services";
import {
  type ConnectionCheck,
  type ConnectionSettings,
  readSamlMetadata,
  testConnectionSettings,
} from "./connection-test";

/** `services.secrets` purpose for OIDC client secrets. */
export const SECRET_PURPOSE = "sso-connection";
/** `oidc_config.secretFormat` for a `clientSecret` encrypted through `services.secrets`. */
export const SECRET_FORMAT = "v1";

export type ConnectionRow = {
  id: string;
  protocol: "oidc" | "saml";
  issuer: string;
  domains: string[];
  /** OIDC only; the secret is never returned. */
  clientId: string | null;
  /** Send back unchanged with a change. */
  base: string;
  /** The stored client secret can't be read, such as after the auth secret changed: enter it again. */
  secretUnreadable: boolean;
};

type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  discoveryEndpoint: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksEndpoint: string;
  userInfoEndpoint?: string;
  pkce: boolean;
  scopes: string[];
  secretFormat?: string;
};

const providerId = z.string().regex(new RegExp(PROVIDER_ID_PATTERN), "Use lowercase letters, numbers and hyphens");
const domains = z
  .array(z.unknown().transform((value) => parseDomain(value)))
  .min(1, "List at least one domain")
  .max(50);
const oidc = z.object({
  issuer: z.url().max(2000),
  clientId: z.string().trim().min(1).max(500),
  clientSecret: z.string().min(1).max(2000),
  discoveryEndpoint: z.url().max(2000).optional(),
});
const saml = z.object({ metadata: z.string().min(1).max(1_000_000) });

const addSchema = z.discriminatedUnion("kind", [
  z.object({ id: providerId, domains, kind: z.literal("oidc"), config: oidc }),
  z.object({ id: providerId, domains, kind: z.literal("saml"), config: saml }),
]);
const updateSchema = z.discriminatedUnion("kind", [
  z.object({
    domains,
    base: z.string().min(1),
    kind: z.literal("oidc"),
    config: oidc.extend({ clientSecret: oidc.shape.clientSecret.optional().or(z.literal("")) }),
  }),
  z.object({ domains, base: z.string().min(1), kind: z.literal("saml"), config: saml }),
]);

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RouteError("invalid", issue ? `${issue.path.join(".") || "request"}: ${issue.message}` : "Invalid");
  }
  return parsed.data;
}

const notFound = () => new RouteError("not_found");
const userIdOf = (actor: ExtensionActor) =>
  "identity" in actor && actor.identity.principal.type === "user" ? actor.identity.principal.userId : null;

/** The stored OIDC config with its client secret readable, or null when it can't be decrypted. */
export async function readableOidcConfig(text: string): Promise<OidcConfig | null> {
  const config = JSON.parse(text) as OidcConfig;
  if (config.secretFormat !== SECRET_FORMAT) return config;
  try {
    const clientSecret = await services().secrets.decrypt(SECRET_PURPOSE, config.clientSecret);
    const { secretFormat: _format, ...rest } = config;
    return { ...rest, clientSecret };
  } catch {
    return null;
  }
}

export function settingsOf(row: typeof ssoProviders.$inferSelect): ConnectionSettings {
  if (row.samlConfig) {
    const config = JSON.parse(row.samlConfig) as { idpMetadata?: { metadata?: string } };
    return { protocol: "saml", metadata: config.idpMetadata?.metadata ?? "" };
  }
  const config = JSON.parse(row.oidcConfig ?? "{}") as { issuer?: string; discoveryEndpoint?: string };
  const issuer = config.issuer ?? row.issuer;
  return {
    protocol: "oidc",
    issuer,
    discoveryEndpoint: config.discoveryEndpoint ?? `${issuer}/.well-known/openid-configuration`,
  };
}

/** The org's connections, oldest first. */
export async function rowsOf(orgId: string) {
  return services()
    .db.select()
    .from(ssoProviders)
    .where(eq(ssoProviders.organizationId, orgId))
    .orderBy(ssoProviders.createdAt, ssoProviders.providerId);
}

async function rowOf(orgId: string, id: string) {
  const [row] = await services()
    .db.select()
    .from(ssoProviders)
    .where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.providerId, id)));
  if (!row) throw notFound();
  return row;
}

export async function listConnections(orgId: string): Promise<ConnectionRow[]> {
  const rows = await rowsOf(orgId);
  return Promise.all(
    rows.map(async (row) => {
      const config = row.oidcConfig ? (JSON.parse(row.oidcConfig) as { clientId?: string }) : null;
      return {
        id: row.providerId,
        protocol: row.samlConfig ? ("saml" as const) : ("oidc" as const),
        issuer: row.issuer,
        domains: row.domain.split(","),
        clientId: config?.clientId ?? null,
        base: row.updatedAt.toISOString(),
        secretUnreadable: row.oidcConfig ? (await readableOidcConfig(row.oidcConfig)) === null : false,
      };
    }),
  );
}

/** The org's connections that list `domain`. */
export async function connectionsFor(orgId: string, domain: string) {
  return (await rowsOf(orgId)).filter((row) => row.domain.split(",").includes(domain));
}

async function requireVerified(orgId: string, listed: string[]) {
  const verified = await verifiedDomains(orgId);
  const unverified = listed.filter((domain) => !verified.has(domain));
  if (unverified.length > 0) {
    throw new RouteError("invalid", `Verify ${unverified.join(", ")} under Domains before connecting it.`);
  }
}

/**
 * The endpoints from an OIDC discovery document, checked against the issuer it claims. The ones the console calls
 * itself at sign-in must be public https addresses, like the document's, unless their origin is trusted.
 */
async function discoverOidc(discoveryEndpoint: string, issuer: string) {
  const trusted = settings.trustedOrigins;
  let document: Record<string, unknown>;
  try {
    document = await fetchOutboundJson(discoveryEndpoint, trusted);
  } catch (error) {
    throw new RouteError("invalid", `Couldn't read ${discoveryEndpoint}: ${(error as Error).message}`);
  }
  if (String(document.issuer ?? "").replace(/\/$/, "") !== issuer) {
    throw new RouteError("invalid", `The discovery document's issuer isn't ${issuer}.`);
  }
  const endpoint = async (name: string, calledFromTheServer: boolean) => {
    const value = document[name];
    if (typeof value !== "string" || !value) throw new RouteError("invalid", `The discovery document has no ${name}.`);
    // The console calls some endpoints itself; people's browsers are sent to the others.
    const problem = calledFromTheServer
      ? await outboundAddressProblem(value, trusted)
      : browserAddressProblem(value, trusted);
    if (problem) throw new RouteError("invalid", `The discovery document's ${name}: ${problem}`);
    return value;
  };
  const userInfo = typeof document.userinfo_endpoint === "string" ? await endpoint("userinfo_endpoint", true) : null;
  return {
    authorizationEndpoint: await endpoint("authorization_endpoint", false),
    tokenEndpoint: await endpoint("token_endpoint", true),
    jwksEndpoint: await endpoint("jwks_uri", true),
    ...(userInfo ? { userInfoEndpoint: userInfo } : {}),
  };
}

type Settings =
  | { kind: "oidc"; config: z.infer<typeof oidc> }
  | { kind: "oidc-keep"; config: Omit<z.infer<typeof oidc>, "clientSecret">; storedSecret: string }
  | { kind: "saml"; config: z.infer<typeof saml> };

/** A connection's stored columns from its settings, with the client secret encrypted. */
async function values(orgId: string, id: string, listed: string[], input: Settings) {
  let issuer: string;
  let oidcConfig: string | null = null;
  let samlConfig: string | null = null;
  if (input.kind === "saml") {
    const { entityId, ssoUrl } = readSamlMetadata(input.config.metadata, settings.trustedOrigins);
    const base = authBaseURL();
    const metadataUrl = `${base}/sso/saml2/sp/metadata?providerId=${id}`;
    issuer = entityId;
    samlConfig = JSON.stringify({
      issuer: entityId,
      entryPoint: ssoUrl,
      callbackUrl: `${base}/sso/saml2/sp/acs/${id}`,
      audience: metadataUrl,
      idpMetadata: { metadata: input.config.metadata },
      spMetadata: { entityID: metadataUrl },
      wantAssertionsSigned: true,
    });
  } else {
    issuer = input.config.issuer.replace(/\/$/, "");
    const discoveryEndpoint = input.config.discoveryEndpoint ?? `${issuer}/.well-known/openid-configuration`;
    // The endpoints are read now and stored, as the plugin's own registration does, so sign-in doesn't need discovery.
    const discovered = await discoverOidc(discoveryEndpoint, issuer);
    const clientSecret =
      input.kind === "oidc"
        ? await services().secrets.encrypt(SECRET_PURPOSE, input.config.clientSecret)
        : input.storedSecret;
    oidcConfig = JSON.stringify({
      issuer,
      clientId: input.config.clientId,
      clientSecret,
      discoveryEndpoint,
      ...discovered,
      pkce: true,
      scopes: ["openid", "email", "profile"],
      secretFormat: SECRET_FORMAT,
    } satisfies OidcConfig);
  }
  const verified = await verifiedDomains(orgId);
  return {
    issuer,
    domain: listed.join(","),
    oidcConfig,
    samlConfig,
    domainVerified: listed.every((domain) => verified.has(domain)),
  };
}

function audit(actor: ExtensionActor, orgId: string, action: string, id: string, details?: Record<string, unknown>) {
  return services().audit.record(actor, {
    action,
    orgId,
    resource: { type: "SsoProvider", id },
    ...(details ? { details } : {}),
  });
}

/** Adds an OIDC or SAML connection for some of the org's verified domains, and returns the org's connections. */
export async function addConnection(actor: ExtensionActor, orgId: string, body: unknown): Promise<ConnectionRow[]> {
  const input = parse(addSchema, body);
  const listed = [...new Set(input.domains)];
  await requireVerified(orgId, listed);
  const columns = await values(orgId, input.id, listed, input);
  try {
    await services()
      .db.insert(ssoProviders)
      .values({ providerId: input.id, organizationId: orgId, userId: userIdOf(actor), ...columns });
  } catch (error) {
    const code = postgresCode(error);
    if (code === "23505") throw new RouteError("taken", "An SSO connection with this id already exists.");
    if (code === "23503") throw new RouteError("invalid", "Each domain must be one of the organization's domains.");
    throw error;
  }
  await audit(actor, orgId, "platform:sso:provider-added", input.id, {
    protocol: input.kind,
    issuer: columns.issuer,
    domains: listed,
  });
  return listConnections(orgId);
}

/**
 * Refuses with `lockout` when the connection would stop serving a domain that requires single sign-on and that no other
 * connection serves: by removing it (`kept` empty), or by changing its domains to `kept`.
 */
async function refuseStranding(orgId: string, row: typeof ssoProviders.$inferSelect, kept: readonly string[]) {
  const rows = await rowsOf(orgId);
  const required = await requiredDomains(orgId);
  const stranded = [...required].filter(
    (domain) =>
      row.domain.split(",").includes(domain) &&
      !kept.includes(domain) &&
      !rows.some((other) => other.id !== row.id && other.domain.split(",").includes(domain)),
  );
  if (stranded.length > 0) {
    throw new RouteError(
      "lockout",
      `Single sign-on is required for ${stranded.join(", ")}, and this is its only connection. Stop requiring it first.`,
    );
  }
}

/** Changes a connection in place. `base` must be the `base` it was read with. An omitted client secret keeps the stored one. */
export async function updateConnection(
  actor: ExtensionActor,
  orgId: string,
  id: string,
  body: unknown,
): Promise<ConnectionRow[]> {
  const input = parse(updateSchema, body);
  const row = await rowOf(orgId, id);
  if (row.updatedAt.toISOString() !== input.base) {
    throw new RouteError("stale", "This changed since you opened it. Reload, then try again.");
  }
  const listed = [...new Set(input.domains)];
  await requireVerified(orgId, listed);
  await refuseStranding(orgId, row, listed);
  let settingsInput: Settings;
  if (input.kind === "saml") settingsInput = input;
  else if (input.config.clientSecret)
    settingsInput = { kind: "oidc", config: { ...input.config, clientSecret: input.config.clientSecret } };
  else {
    const stored = row.oidcConfig ? await readableOidcConfig(row.oidcConfig) : null;
    if (!stored) throw new RouteError("invalid", "The stored client secret can't be read. Enter it again.");
    // The stored secret belongs to the identity provider it was entered for: it's sent to the token endpoint at each
    // sign-in, so keeping it while pointing the connection elsewhere would hand it to whoever runs the new address.
    const issuer = input.config.issuer.replace(/\/$/, "");
    const discovery = input.config.discoveryEndpoint ?? `${issuer}/.well-known/openid-configuration`;
    if (issuer !== stored.issuer || discovery !== stored.discoveryEndpoint) {
      throw new RouteError(
        "invalid",
        "Enter the client secret again when the issuer or its discovery address changes.",
      );
    }
    const { clientSecret: _omitted, ...config } = input.config;
    settingsInput = {
      kind: "oidc-keep",
      config,
      storedSecret: await services().secrets.encrypt(SECRET_PURPOSE, stored.clientSecret),
    };
  }
  const columns = await values(orgId, id, listed, settingsInput);
  const updated = await services()
    .db.update(ssoProviders)
    .set(columns)
    .where(
      and(eq(ssoProviders.id, row.id), sql`date_trunc('milliseconds', ${ssoProviders.updatedAt}) = ${row.updatedAt}`),
    )
    .returning({ id: ssoProviders.id });
  if (updated.length === 0) throw new RouteError("stale", "This changed since you opened it. Reload, then try again.");
  await audit(actor, orgId, "platform:sso:provider-updated", id, {
    protocol: input.kind,
    issuer: columns.issuer,
    domains: listed,
  });
  return listConnections(orgId);
}

/** Removes a connection. Sessions it created lose access to orgs that require single sign-on on their next request. */
export async function removeConnection(actor: ExtensionActor, orgId: string, id: string): Promise<void> {
  const row = await rowOf(orgId, id);
  await refuseStranding(orgId, row, []);
  const removed = await services()
    .db.delete(ssoProviders)
    .where(eq(ssoProviders.id, row.id))
    .returning({ id: ssoProviders.id });
  if (removed.length === 0) throw notFound();
  await audit(actor, orgId, "platform:sso:provider-removed", id);
}

/** Runs a connection's checks now. Nothing is stored. */
export async function testConnection(orgId: string, id: string): Promise<{ ok: boolean; checks: ConnectionCheck[] }> {
  const checks = await testRow(await rowOf(orgId, id));
  return { ok: checks.every((check) => check.ok), checks };
}

export async function testRow(row: typeof ssoProviders.$inferSelect): Promise<ConnectionCheck[]> {
  const checks = await testConnectionSettings(settingsOf(row), new Date(), settings.trustedOrigins);
  if (row.oidcConfig && (await readableOidcConfig(row.oidcConfig)) === null) {
    checks.push({ name: "secret", ok: false, message: "The stored client secret can't be read. Enter it again." });
  }
  return checks;
}
