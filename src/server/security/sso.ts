/**
 * Single sign-on connections and the single sign-on requirement (feature 007, FR-033a, FR-034a, contracts/http.md),
 * authorized with platform:sso:manage, over feature 003's functions. Lockout refusals keep admins able to sign in.
 */
import "server-only";

import { and, eq } from "drizzle-orm";

import { orgDomains, ssoProviders } from "../../db/schema/sso";
import {
  addSsoProvider,
  auditSsoChange,
  CorePlatformAdminError,
  listSsoProviders,
  type OidcProviderConfig,
  providerValues,
  removeSsoProvider,
  type SamlProviderConfig,
  setSsoRequired,
} from "../auth/admin";
import type { Access } from "../authz/access";
import { type ConnectionCheck, type ConnectionSettings, testConnectionSettings } from "./connection-test";
import { atomically, authorizedContext } from "./context";

export type SsoConnectionRow = {
  id: string;
  protocol: "oidc" | "saml";
  issuer: string;
  domains: string[];
  /** OIDC only; the secret is never returned. */
  clientId: string | null;
  /** Send back unchanged with a change. */
  base: string;
};

type ConnectionInput = { kind: "oidc"; config: OidcProviderConfig } | { kind: "saml"; config: SamlProviderConfig };

const notFound = () => new CorePlatformAdminError("not-found", "Not found");

function settingsOf(row: typeof ssoProviders.$inferSelect): ConnectionSettings {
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

export async function listSsoConnections(access: Access): Promise<SsoConnectionRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const listed = await listSsoProviders(context, { orgId });
  const rows = await context.db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, orgId));
  return listed.map((item) => {
    const row = rows.find((candidate) => candidate.providerId === item.providerId);
    const oidc = row?.oidcConfig ? (JSON.parse(row.oidcConfig) as { clientId?: string }) : null;
    return {
      id: item.providerId,
      protocol: item.protocol,
      issuer: item.issuer,
      domains: item.domains,
      clientId: oidc?.clientId ?? null,
      base: row?.updatedAt.toISOString() ?? "",
    };
  });
}

async function requireVerified(db: Parameters<typeof listSsoProviders>[0]["db"], orgId: string, domains: string[]) {
  const rows = await db.select().from(orgDomains).where(eq(orgDomains.orgId, orgId));
  const unverified = domains.filter((domain) => !rows.some((row) => row.domain === domain && row.verifiedAt));
  if (unverified.length > 0) {
    throw new CorePlatformAdminError("invalid", `Verify ${unverified.join(", ")} in Org tenant before connecting it.`);
  }
}

const providerInput = (input: ConnectionInput) =>
  input.kind === "oidc" ? { oidc: input.config } : { saml: input.config };

export async function addSsoConnection(
  access: Access,
  input: { id: string; domains: string[] } & ConnectionInput,
): Promise<SsoConnectionRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const domains = input.domains.map((domain) => domain.trim().toLowerCase());
  await requireVerified(context.db, orgId, domains);
  await atomically(context, (tx) =>
    addSsoProvider(tx, { orgId, providerId: input.id, domains, ...providerInput(input) }),
  );
  return listSsoConnections(access);
}

/** Changes a connection in place. An omitted OIDC client secret keeps the stored one. */
export async function updateSsoConnection(
  access: Access,
  input: { id: string; domains: string[]; base: string } & (
    | { kind: "oidc"; config: Omit<OidcProviderConfig, "clientSecret"> & { clientSecret?: string } }
    | { kind: "saml"; config: SamlProviderConfig }
  ),
): Promise<SsoConnectionRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const [row] = await context.db
    .select()
    .from(ssoProviders)
    .where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.providerId, input.id)));
  if (!row) throw notFound();
  if (row.updatedAt.toISOString() !== input.base) {
    throw new CorePlatformAdminError("stale", "This changed since you opened it. Reload, then try again.");
  }
  const domains = input.domains.map((domain) => domain.trim().toLowerCase());
  await requireVerified(context.db, orgId, domains);
  await refuseStranding(context.db, orgId, input.id, domains);
  const settings: ConnectionInput =
    input.kind === "oidc"
      ? {
          kind: "oidc",
          config: {
            ...input.config,
            // An omitted or empty secret keeps the stored one.
            clientSecret: input.config.clientSecret
              ? input.config.clientSecret
              : ((JSON.parse(row.oidcConfig ?? "{}") as { clientSecret?: string }).clientSecret ?? ""),
          },
        }
      : input;
  const values = await providerValues(context, { orgId, providerId: input.id, domains }, providerInput(settings));
  await atomically(context, async (tx) => {
    await tx.db.update(ssoProviders).set(values).where(eq(ssoProviders.id, row.id));
    await auditSsoChange(tx, {
      action: "platform:sso:provider-updated",
      orgId,
      resourceType: "SsoProvider",
      resourceId: input.id,
      details: { protocol: input.kind, issuer: values.issuer, domains },
    });
  });
  return listSsoConnections(access);
}

/**
 * Refuses with `lockout` when the connection would stop serving a domain that requires single sign-on and that no other
 * connection serves: by removing it (`kept` empty), or by changing its domains to `kept`.
 */
async function refuseStranding(
  db: Parameters<typeof listSsoProviders>[0]["db"],
  orgId: string,
  providerId: string,
  kept: readonly string[],
) {
  const rows = await db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, orgId));
  const row = rows.find((candidate) => candidate.providerId === providerId);
  if (!row) throw notFound();
  const required = (await db.select().from(orgDomains).where(eq(orgDomains.orgId, orgId))).filter(
    (domain) => domain.ssoRequired,
  );
  const stranded = required.filter(
    (domain) =>
      row.domain.split(",").includes(domain.domain) &&
      !kept.includes(domain.domain) &&
      !rows.some((other) => other.id !== row.id && other.domain.split(",").includes(domain.domain)),
  );
  if (stranded.length > 0) {
    throw new CorePlatformAdminError(
      "lockout",
      `Single sign-on is required for ${stranded.map((domain) => domain.domain).join(", ")}, and this is its only connection. Stop requiring it first.`,
    );
  }
}

export async function removeSsoConnection(access: Access, input: { id: string }): Promise<void> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  await refuseStranding(context.db, orgId, input.id, []);
  await atomically(context, (tx) => removeSsoProvider(tx, { orgId, providerId: input.id }));
}

/** Runs the connection's checks now (research R15). Nothing is stored. */
export async function testSsoConnection(
  access: Access,
  input: { id: string },
): Promise<{ ok: boolean; checks: ConnectionCheck[] }> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const [row] = await context.db
    .select()
    .from(ssoProviders)
    .where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.providerId, input.id)));
  if (!row) throw notFound();
  const checks = await testConnectionSettings(settingsOf(row), new Date(), context.trustedOrigins);
  return { ok: checks.every((check) => check.ok), checks };
}

/**
 * Requires single sign-on for a verified domain, or stops requiring it. Turning it on tests every connection the domain
 * uses first, and refuses when there's none or one fails (FR-034a).
 */
export async function setDomainSsoRequired(
  access: Access,
  input: { domain: string; required: boolean },
): Promise<void> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const domain = input.domain.trim().toLowerCase();
  const [known] = await context.db
    .select({ id: orgDomains.id })
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (!known) throw notFound();
  if (input.required) {
    const rows = (await context.db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, orgId))).filter(
      (row) => row.domain.split(",").includes(domain),
    );
    if (rows.length === 0) {
      throw new CorePlatformAdminError(
        "invalid",
        `Connect an identity provider for ${domain} before requiring single sign-on.`,
      );
    }
    // Feature 003 requires every member's session in an org that requires single sign-on to come through one of the
    // org's connections. Someone signed in another way would lock themselves out on their next request (FR-034a).
    const orgProviders = await context.db
      .select({ providerId: ssoProviders.providerId })
      .from(ssoProviders)
      .where(eq(ssoProviders.organizationId, orgId));
    const via = access.identity.ssoProviderId;
    if (!via || !orgProviders.some((row) => row.providerId === via)) {
      throw new CorePlatformAdminError(
        "lockout",
        "Sign in through the organization's identity provider first. Once single sign-on is required, every member must sign in that way, so you'd lose access otherwise.",
      );
    }
    const failed: ConnectionCheck[] = [];
    for (const row of rows)
      failed.push(
        ...(await testConnectionSettings(settingsOf(row), new Date(), context.trustedOrigins)).filter(
          (check) => !check.ok,
        ),
      );
    if (failed.length > 0) {
      throw new CorePlatformAdminError(
        "invalid",
        `The connection's test failed, so single sign-on wasn't required: ${failed.map((check) => check.message).join(" ")}`,
        { problems: failed.map((check) => check.message) },
      );
    }
  }
  await atomically(context, (tx) => setSsoRequired(tx, { orgId, domain, required: input.required }));
}
