/**
 * Server functions that the operator CLI uses now and feature 004's admin screens will use behind `authorize()`
 * (FR-021, contracts/server-auth.md). Internal: not exported from `./server` until feature 004. They take an
 * AdminContext rather than the auth object, and import no Better Auth code, so the CLI can call them with only a
 * database and a base URL.
 */
import "server-only";

import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { scimTokens } from "../../db/schema/scim";
import { orgDomains, ssoProviders } from "../../db/schema/sso";
import { recordAuthEvent } from "./audit";
import { generateKey, orgRequiresSso } from "./credentials";
import { fetchOutboundJson, outboundAddressProblem } from "./outbound";
import { randomBytes } from "node:crypto";

export type AdminContext = {
  db: CorePlatformDatabase;
  baseURL: string;
  /** "cli" for the operator CLI; "auth" for the console (FR-029). */
  source?: "auth" | "cli" | undefined;
  /** Who is acting, for the audit record. The CLI acts as the installation. */
  actor?:
    | { type: "user"; id: string; label?: string | undefined }
    | { type: "system"; label?: string | undefined }
    | undefined;
  /** For tests: looks up DNS TXT records. Defaults to node:dns. */
  resolveTxt?: ((name: string) => Promise<string[][]>) | undefined;
  /**
   * Origins an admin's identity provider may be at although they aren't public https addresses, such as an internal
   * provider: the auth options' `trustedOrigins` (code review 2026-11-11, P1 #10).
   */
  trustedOrigins?: readonly string[] | undefined;
};

/**
 * "stale", "escalation" and "lockout" come from feature 004's authorization functions; "limit" (too many invitations or
 * orgs) and "managed" (records the identity provider manages) from feature 005's.
 */
export type AdminErrorCode =
  | "not-found"
  | "sso-required"
  | "invalid"
  | "taken"
  | "stale"
  | "escalation"
  | "lockout"
  | "limit"
  | "managed"
  | "provider-not-configured"
  // Feature 009 (contracts/http.md, "New error codes"), each 409.
  | "keys-disabled"
  | "seat-limit"
  | "app-limit"
  | "module-read-only";

/** A refused admin action. "not-found" is also the answer for another org's record (constitution Principle II). */
export class CorePlatformAdminError extends Error {
  constructor(
    readonly code: AdminErrorCode,
    message: string,
    /**
     * Plain-language problems ("invalid"), per-field messages for forms ("invalid"), the actions and scopes an admin
     * lacks ("escalation"), or the field that's already in use ("taken").
     */
    readonly detail?: {
      problems?: string[];
      fields?: { path: string; message: string }[];
      missing?: { action: string; scope: string }[];
      field?: string;
      /** Feature 009: why a license key was refused (contracts/license-key.md). */
      reason?: string;
    },
  ) {
    super(message);
    this.name = "CorePlatformAdminError";
  }
}

function invalid(error: z.ZodError): never {
  throw new CorePlatformAdminError("invalid", error.issues.map((issue) => issue.message).join("; "));
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) invalid(result.error);
  return result.data;
}

const notFound = () => new CorePlatformAdminError("not-found", "Not found");
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

async function appInOrg(db: CorePlatformDatabase, appId: string | undefined, orgId: string) {
  if (!appId) return;
  const [app] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.id, appId), eq(apps.orgId, orgId), isNull(apps.removedAt)));
  if (!app) throw notFound();
}

const personalTokenInput = z.object({
  userId: z.uuid(),
  orgId: z.uuid(),
  appId: z.uuid().optional(),
  name: z.string().trim().min(1).max(200),
  expiresAt: z.date(),
  viaSsoSession: z.boolean(),
});

/**
 * Creates a personal token for a person in one org, optionally limited to one App, expiring within a year (FR-022a).
 * In an SSO-required org, only an SSO session may create one (FR-022c). The token is returned once only.
 */
export async function createPersonalToken(
  context: AdminContext,
  input: z.input<typeof personalTokenInput>,
): Promise<{ id: string; token: string }> {
  const data = parse(personalTokenInput, input);
  const now = Date.now();
  if (data.expiresAt.getTime() <= now || data.expiresAt.getTime() > now + YEAR_MS) {
    throw new CorePlatformAdminError("invalid", "A personal token must expire within a year.");
  }
  const { db } = context;
  const [member] = await db
    .select({ email: users.email })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(
      and(
        eq(orgMembers.userId, data.userId),
        eq(orgMembers.orgId, data.orgId),
        eq(orgMembers.status, "active"),
        eq(users.status, "active"),
        isNull(users.removedAt),
        isNull(orgs.removedAt),
      ),
    );
  if (!member) throw notFound();
  await appInOrg(db, data.appId, data.orgId);
  if ((await orgRequiresSso(db, data.orgId)) && !data.viaSsoSession) {
    throw new CorePlatformAdminError(
      "sso-required",
      "This organization requires single sign-on, so personal tokens can only be created from an SSO session.",
    );
  }

  const { key, prefix, hash } = generateKey();
  const id = newId();
  await db.insert(apiKeys).values({
    id,
    orgId: data.orgId,
    userId: data.userId,
    appId: data.appId ?? null,
    name: data.name,
    keyPrefix: prefix,
    keyHash: hash,
    expiresAt: data.expiresAt,
    createdWithSso: data.viaSsoSession,
    createdAt: new Date(now),
  });
  await recordAuthEvent(db, {
    action: "platform:auth:personal-token-created",
    kind: "admin_change",
    orgId: data.orgId,
    appId: data.appId ?? null,
    actor: context.actor ?? { type: "user", id: data.userId, label: member.email },
    resourceType: "PersonalToken",
    resourceId: id,
    details: { userId: data.userId, name: data.name, expiresAt: data.expiresAt.toISOString() },
    source: context.source,
  });
  return { id, token: key };
}

/** Revokes one of the person's own personal tokens. Anyone else's, or a missing one, is "not-found". */
export async function revokePersonalToken(context: AdminContext, input: { id: string; userId: string }): Promise<void> {
  const data = parse(z.object({ id: z.uuid(), userId: z.uuid() }), input);
  const [revoked] = await context.db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, data.id), eq(apiKeys.userId, data.userId), isNull(apiKeys.revokedAt)))
    .returning({ orgId: apiKeys.orgId, appId: apiKeys.appId });
  if (!revoked) throw notFound();
  await recordAuthEvent(context.db, {
    action: "platform:auth:personal-token-revoked",
    kind: "admin_change",
    orgId: revoked.orgId,
    appId: revoked.appId,
    actor: context.actor ?? { type: "user", id: data.userId },
    resourceType: "PersonalToken",
    resourceId: data.id,
    source: context.source,
  });
}

/** A person's personal tokens, newest first, without their secrets. */
export async function listPersonalTokens(context: AdminContext, input: { userId: string }) {
  const data = parse(z.object({ userId: z.uuid() }), input);
  return context.db
    .select({
      id: apiKeys.id,
      orgId: apiKeys.orgId,
      appId: apiKeys.appId,
      name: apiKeys.name,
      prefix: apiKeys.keyPrefix,
      expiresAt: apiKeys.expiresAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.userId, data.userId))
    .orderBy(desc(apiKeys.createdAt));
}

const serviceAccountKeyInput = z.object({
  serviceAccountId: z.uuid(),
  appId: z.uuid().optional(),
  name: z.string().trim().min(1).max(200),
  expiresAt: z.date().optional(),
});

/** Creates a key for a service account, in its org and optionally one App (FR-022). Feature 008's screens use it. */
export async function createServiceAccountKey(
  context: AdminContext,
  input: z.input<typeof serviceAccountKeyInput>,
): Promise<{ id: string; key: string }> {
  const data = parse(serviceAccountKeyInput, input);
  const { db } = context;
  const [account] = await db
    .select({ orgId: serviceAccounts.orgId, name: serviceAccounts.name })
    .from(serviceAccounts)
    .innerJoin(orgs, eq(orgs.id, serviceAccounts.orgId))
    .where(
      and(
        eq(serviceAccounts.id, data.serviceAccountId),
        eq(serviceAccounts.status, "active"),
        isNull(serviceAccounts.removedAt),
        isNull(orgs.removedAt),
      ),
    );
  if (!account) throw notFound();
  await appInOrg(db, data.appId, account.orgId);
  if (data.expiresAt && data.expiresAt.getTime() <= Date.now()) {
    throw new CorePlatformAdminError("invalid", "The expiry must be in the future.");
  }
  const { key, prefix, hash } = generateKey();
  const id = newId();
  await db.insert(apiKeys).values({
    id,
    orgId: account.orgId,
    serviceAccountId: data.serviceAccountId,
    appId: data.appId ?? null,
    name: data.name,
    keyPrefix: prefix,
    keyHash: hash,
    expiresAt: data.expiresAt ?? null,
  });
  await recordAuthEvent(db, {
    action: "platform:auth:api-key-created",
    kind: "admin_change",
    orgId: account.orgId,
    appId: data.appId ?? null,
    actor: context.actor ?? { type: "system" },
    resourceType: "ApiKey",
    resourceId: id,
    details: { serviceAccountId: data.serviceAccountId, name: data.name },
    source: context.source,
  });
  return { id, key };
}

/** Revokes a service account key in the given org. A key in another org, or a missing one, is "not-found". */
export async function revokeServiceAccountKey(
  context: AdminContext,
  input: { id: string; orgId: string },
): Promise<void> {
  const data = parse(z.object({ id: z.uuid(), orgId: z.uuid() }), input);
  const [revoked] = await context.db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(apiKeys.id, data.id), eq(apiKeys.orgId, data.orgId), isNull(apiKeys.userId), isNull(apiKeys.revokedAt)),
    )
    .returning({ appId: apiKeys.appId, serviceAccountId: apiKeys.serviceAccountId });
  if (!revoked) throw notFound();
  await recordAuthEvent(context.db, {
    action: "platform:auth:api-key-revoked",
    kind: "admin_change",
    orgId: data.orgId,
    appId: revoked.appId,
    actor: context.actor ?? { type: "system" },
    resourceType: "ApiKey",
    resourceId: data.id,
    details: { serviceAccountId: revoked.serviceAccountId },
    source: context.source,
  });
}

// SSO: domains and connections (US6, FR-014 to FR-016, FR-021).

const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const domainInput = z.object({
  orgId: z.uuid(),
  domain: z.string().trim().toLowerCase().max(253).regex(DOMAIN, "Enter a domain such as example.com"),
});

/** The DNS record that proves an org owns a domain. */
export function verificationRecordName(domain: string) {
  return `_core-platform-verification.${domain}`;
}

function audit(context: AdminContext, event: Omit<Parameters<typeof recordAuthEvent>[1], "actor" | "source" | "kind">) {
  return recordAuthEvent(context.db, {
    ...event,
    kind: "admin_change",
    actor: context.actor ?? { type: "system" },
    source: context.source,
  });
}

/** The Postgres error code, which Drizzle puts on the error's cause. */
function postgresCode(error: unknown): string | undefined {
  const failure = error as { cause?: { code?: string }; code?: string } | null | undefined;
  return failure?.code ?? failure?.cause?.code;
}

/**
 * Adds a domain to an org and returns the DNS TXT record to create. A domain another org holds is "taken" (FR-014).
 * Adding a domain the org already has returns its record again.
 */
export async function addOrgDomain(
  context: AdminContext,
  input: { orgId: string; domain: string },
): Promise<{ txtName: string; txtValue: string }> {
  const data = parse(domainInput, input);
  const [existing] = await context.db.select().from(orgDomains).where(eq(orgDomains.domain, data.domain));
  if (existing && existing.orgId !== data.orgId)
    throw new CorePlatformAdminError("taken", "Another organization holds this domain.");
  if (existing) return { txtName: verificationRecordName(data.domain), txtValue: existing.verificationToken };
  const [org] = await context.db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.id, data.orgId), isNull(orgs.removedAt)));
  if (!org) throw notFound();
  const token = `core-platform-verification=${randomBytes(24).toString("base64url")}`;
  await context.db.insert(orgDomains).values({ orgId: data.orgId, domain: data.domain, verificationToken: token });
  await audit(context, {
    action: "platform:sso:domain-added",
    orgId: data.orgId,
    resourceType: "OrgDomain",
    resourceId: data.domain,
  });
  return { txtName: verificationRecordName(data.domain), txtValue: token };
}

/** Marks the providers whose domains are all verified, which is what lets the SSO plugin sign people in with them. */
async function refreshProviderVerification(db: CorePlatformDatabase, orgId: string) {
  const verified = new Set(
    (
      await db
        .select({ domain: orgDomains.domain })
        .from(orgDomains)
        .where(and(eq(orgDomains.orgId, orgId), isNotNull(orgDomains.verifiedAt)))
    ).map((row) => row.domain),
  );
  for (const provider of await db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, orgId))) {
    const all = provider.domain.split(",").every((domain) => verified.has(domain.trim().toLowerCase()));
    if (all !== provider.domainVerified) {
      await db.update(ssoProviders).set({ domainVerified: all }).where(eq(ssoProviders.id, provider.id));
    }
  }
}

/** Checks the DNS TXT record. "not-found" means the record isn't there yet: create it, wait, and try again. */
export async function verifyOrgDomain(
  context: AdminContext,
  input: { orgId: string; domain: string },
): Promise<"verified" | "not-found"> {
  const data = parse(domainInput, input);
  const [row] = await context.db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, data.orgId), eq(orgDomains.domain, data.domain)));
  if (!row) throw notFound();
  if (!row.verifiedAt) {
    const resolveTxt = context.resolveTxt ?? (await import("node:dns/promises")).resolveTxt;
    const records = await resolveTxt(verificationRecordName(data.domain)).catch(() => [] as string[][]);
    if (!records.some((chunks) => chunks.join("") === row.verificationToken)) return "not-found";
    await context.db.update(orgDomains).set({ verifiedAt: new Date() }).where(eq(orgDomains.id, row.id));
    await audit(context, {
      action: "platform:sso:domain-verified",
      orgId: data.orgId,
      resourceType: "OrgDomain",
      resourceId: data.domain,
    });
  }
  await refreshProviderVerification(context.db, data.orgId);
  return "verified";
}

/** Requires SSO for a verified domain, or stops requiring it (FR-016). An unverified domain is refused. */
export async function setSsoRequired(
  context: AdminContext,
  input: { orgId: string; domain: string; required: boolean },
): Promise<void> {
  const data = parse(domainInput.extend({ required: z.boolean() }), input);
  const [row] = await context.db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, data.orgId), eq(orgDomains.domain, data.domain)));
  if (!row) throw notFound();
  if (data.required && !row.verifiedAt) {
    throw new CorePlatformAdminError("invalid", "Verify the domain before requiring SSO for it.");
  }
  await context.db.update(orgDomains).set({ ssoRequired: data.required }).where(eq(orgDomains.id, row.id));
  await audit(context, {
    action: "platform:sso:required-changed",
    orgId: data.orgId,
    resourceType: "OrgDomain",
    resourceId: data.domain,
    details: { required: data.required },
  });
}

/** Removes a domain so another org can claim it. Refused while one of the org's SSO connections lists it. */
export async function removeOrgDomain(
  context: AdminContext,
  input: { orgId: string; domain: string },
): Promise<"removed" | "not-found" | "in-use"> {
  const data = parse(domainInput, input);
  try {
    const removed = await context.db
      .delete(orgDomains)
      .where(and(eq(orgDomains.orgId, data.orgId), eq(orgDomains.domain, data.domain)))
      .returning({ id: orgDomains.id });
    if (removed.length === 0) return "not-found";
  } catch (error) {
    if (postgresCode(error) === "23503") return "in-use";
    throw error;
  }
  await audit(context, {
    action: "platform:sso:domain-removed",
    orgId: data.orgId,
    resourceType: "OrgDomain",
    resourceId: data.domain,
  });
  return "removed";
}

export type OidcProviderConfig = { issuer: string; clientId: string; clientSecret: string; discoveryEndpoint?: string };
export type SamlProviderConfig = { metadata: string };

const providerInput = z.object({
  orgId: z.uuid(),
  providerId: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, "Use lowercase letters, numbers and hyphens"),
  domains: z.array(domainInput.shape.domain).min(1),
});

/**
 * The endpoints from an OIDC discovery document, checked against the issuer it claims. The ones the console calls
 * itself must be public https addresses, like the document's, unless their origin is trusted.
 */
async function discoverOidc(discoveryEndpoint: string, issuer: string, trustedOrigins: readonly string[] = []) {
  let document: Record<string, unknown>;
  try {
    document = await fetchOutboundJson(discoveryEndpoint, trustedOrigins);
  } catch (error) {
    throw new CorePlatformAdminError("invalid", `Couldn't read ${discoveryEndpoint}: ${(error as Error).message}`);
  }
  if (String(document.issuer ?? "").replace(/\/$/, "") !== issuer) {
    throw new CorePlatformAdminError("invalid", `The discovery document's issuer isn't ${issuer}.`);
  }
  // The token, key set and user info endpoints are called from the server at sign-in, by Better Auth, so their names
  // are resolved and checked now. A name that changes its answers later needs the egress rules docs/auth.md describes.
  const endpoint = async (name: string, calledFromTheServer: boolean) => {
    const value = document[name];
    if (typeof value !== "string" || !value) {
      throw new CorePlatformAdminError("invalid", `The discovery document has no ${name}.`);
    }
    const problem = calledFromTheServer ? await outboundAddressProblem(value, trustedOrigins) : null;
    if (problem) throw new CorePlatformAdminError("invalid", `The discovery document's ${name}: ${problem}`);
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

/** The entity id and sign-in URL from SAML IdP metadata. Better Auth parses the rest of it. */
export function readSamlMetadata(metadata: string): { entityId: string; ssoUrl: string } {
  const entityId = /entityID="([^"]+)"/.exec(metadata)?.[1];
  const ssoUrl = /<(?:\w+:)?SingleSignOnService[^>]*Location="([^"]+)"/.exec(metadata)?.[1];
  if (!entityId || !ssoUrl) {
    throw new CorePlatformAdminError(
      "invalid",
      "The SAML metadata needs an entityID and a SingleSignOnService location.",
    );
  }
  return { entityId, ssoUrl };
}

/** Adds an OIDC or SAML connection for some of the org's domains (FR-015). */
export async function addSsoProvider(
  context: AdminContext,
  input: { orgId: string; providerId: string; domains: string[] } & (
    | { oidc: OidcProviderConfig }
    | { saml: SamlProviderConfig }
  ),
): Promise<void> {
  const data = parse(providerInput, input);
  const { db } = context;
  const [org] = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.id, data.orgId), isNull(orgs.removedAt)));
  if (!org) throw notFound();
  const values = await providerValues(context, data, input);
  try {
    await db.insert(ssoProviders).values(values);
  } catch (error) {
    const code = postgresCode(error);
    if (code === "23505") throw new CorePlatformAdminError("taken", "An SSO connection with this id already exists.");
    if (code === "23503")
      throw new CorePlatformAdminError("invalid", "Each domain must be one of the organization's domains.");
    throw error;
  }
  await audit(context, {
    action: "platform:sso:provider-added",
    orgId: data.orgId,
    resourceType: "SsoProvider",
    resourceId: data.providerId,
    details: { protocol: "oidc" in input ? "oidc" : "saml", issuer: values.issuer, domains: data.domains },
  });
}

/**
 * A connection's stored row from its settings: OIDC endpoints read from the discovery document, or SAML endpoints from
 * the metadata. Shared by adding and, in feature 007, changing a connection.
 */
export async function providerValues(
  context: AdminContext,
  data: { orgId: string; providerId: string; domains: string[] },
  input: { oidc: OidcProviderConfig } | { saml: SamlProviderConfig },
) {
  const { db, baseURL } = context;
  let issuer: string;
  let oidcConfig: string | null = null;
  let samlConfig: string | null = null;
  if ("oidc" in input) {
    const oidc = parse(
      z.object({
        issuer: z.url(),
        clientId: z.string().min(1),
        clientSecret: z.string().min(1),
        discoveryEndpoint: z.url().optional(),
      }),
      input.oidc,
    );
    issuer = oidc.issuer.replace(/\/$/, "");
    const discoveryEndpoint = oidc.discoveryEndpoint ?? `${issuer}/.well-known/openid-configuration`;
    // The endpoints are read now, as the plugin's own registration does, and stored. Otherwise Better Auth would
    // discover them at sign-in, which requires the identity provider to be a trusted origin for every request.
    const discovered = await discoverOidc(discoveryEndpoint, issuer, context.trustedOrigins);
    oidcConfig = JSON.stringify({
      issuer,
      clientId: oidc.clientId,
      clientSecret: oidc.clientSecret,
      discoveryEndpoint,
      ...discovered,
      pkce: true,
      scopes: ["openid", "email", "profile"],
    });
  } else {
    const { entityId, ssoUrl } = readSamlMetadata(input.saml.metadata);
    issuer = entityId;
    samlConfig = JSON.stringify({
      issuer: entityId,
      entryPoint: ssoUrl,
      callbackUrl: `${baseURL}/api/auth/sso/saml2/sp/acs/${data.providerId}`,
      audience: `${baseURL}/api/auth/sso/saml2/sp/metadata?providerId=${data.providerId}`,
      idpMetadata: { metadata: input.saml.metadata },
      spMetadata: { entityID: `${baseURL}/api/auth/sso/saml2/sp/metadata?providerId=${data.providerId}` },
      wantAssertionsSigned: true,
    });
  }
  const verified = await db
    .select({ domain: orgDomains.domain })
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, data.orgId), isNotNull(orgDomains.verifiedAt)));
  const verifiedDomains = new Set(verified.map((row) => row.domain));
  return {
    providerId: data.providerId,
    organizationId: data.orgId,
    issuer,
    domain: data.domains.join(","),
    oidcConfig,
    samlConfig,
    domainVerified: data.domains.every((domain) => verifiedDomains.has(domain)),
  };
}

/** Records an admin change to SSO settings, as the other functions here do (feature 007's connection updates). */
export function auditSsoChange(
  context: AdminContext,
  event: { action: string; orgId: string; resourceType: string; resourceId: string; details?: Record<string, unknown> },
) {
  return audit(context, event);
}

/** Removes a connection. Sessions it created lose access to SSO-required orgs on their next request. */
export async function removeSsoProvider(
  context: AdminContext,
  input: { orgId: string; providerId: string },
): Promise<void> {
  const data = parse(z.object({ orgId: z.uuid(), providerId: z.string().min(1) }), input);
  const removed = await context.db
    .delete(ssoProviders)
    .where(and(eq(ssoProviders.organizationId, data.orgId), eq(ssoProviders.providerId, data.providerId)))
    .returning({ id: ssoProviders.id });
  if (removed.length === 0) throw notFound();
  await audit(context, {
    action: "platform:sso:provider-removed",
    orgId: data.orgId,
    resourceType: "SsoProvider",
    resourceId: data.providerId,
  });
}

/** An org's connections, without their secrets. */
export async function listSsoProviders(context: AdminContext, input: { orgId: string }) {
  const data = parse(z.object({ orgId: z.uuid() }), input);
  const rows = await context.db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, data.orgId));
  return rows.map((row) => ({
    providerId: row.providerId,
    protocol: row.samlConfig ? ("saml" as const) : ("oidc" as const),
    issuer: row.issuer,
    domains: row.domain.split(","),
    domainVerified: row.domainVerified,
  }));
}

// SCIM tokens (US7, FR-019).

/** Creates an org's SCIM token. The token is returned once; only its prefix and a SHA-256 are kept. */
export async function createScimToken(
  context: AdminContext,
  input: { orgId: string; name: string },
): Promise<{ id: string; token: string; baseUrl: string }> {
  const data = parse(z.object({ orgId: z.uuid(), name: z.string().trim().min(1).max(200) }), input);
  const [org] = await context.db
    .select({ id: orgs.id })
    .from(orgs)
    .where(and(eq(orgs.id, data.orgId), isNull(orgs.removedAt)));
  if (!org) throw notFound();
  // Its identity provider may manage only people in the org's verified domains (FR-019), so it needs one first.
  const [domain] = await context.db
    .select({ id: orgDomains.id })
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, data.orgId), isNotNull(orgDomains.verifiedAt)));
  if (!domain) {
    throw new CorePlatformAdminError(
      "invalid",
      "Verify one of the org's email domains first. SCIM provisions only people in the org's verified domains.",
    );
  }
  const { key, prefix, hash } = generateKey("scim");
  const id = newId();
  await context.db
    .insert(scimTokens)
    .values({ id, orgId: data.orgId, name: data.name, tokenPrefix: prefix, tokenHash: hash });
  await audit(context, {
    action: "platform:scim:token-created",
    orgId: data.orgId,
    resourceType: "ScimToken",
    resourceId: id,
    details: { name: data.name },
  });
  return { id, token: key, baseUrl: `${context.baseURL}/api/core-platform/v1/scim/v2` };
}

/** Revokes a SCIM token in the given org. Another org's token, or a missing one, is "not-found". */
export async function revokeScimToken(context: AdminContext, input: { orgId: string; id: string }): Promise<void> {
  const data = parse(z.object({ orgId: z.uuid(), id: z.uuid() }), input);
  const revoked = await context.db
    .update(scimTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(scimTokens.id, data.id), eq(scimTokens.orgId, data.orgId), isNull(scimTokens.revokedAt)))
    .returning({ id: scimTokens.id });
  if (revoked.length === 0) throw notFound();
  await audit(context, {
    action: "platform:scim:token-revoked",
    orgId: data.orgId,
    resourceType: "ScimToken",
    resourceId: data.id,
  });
}

/** An org's SCIM tokens, without their secrets. */
export async function listScimTokens(context: AdminContext, input: { orgId: string }) {
  const data = parse(z.object({ orgId: z.uuid() }), input);
  return context.db
    .select({
      id: scimTokens.id,
      name: scimTokens.name,
      prefix: scimTokens.tokenPrefix,
      revokedAt: scimTokens.revokedAt,
      lastUsedAt: scimTokens.lastUsedAt,
      createdAt: scimTokens.createdAt,
    })
    .from(scimTokens)
    .where(eq(scimTokens.orgId, data.orgId))
    .orderBy(desc(scimTokens.createdAt));
}
