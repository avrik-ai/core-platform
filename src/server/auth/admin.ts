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
import { recordAuthEvent } from "./audit";
import { generateKey, orgRequiresSso } from "./credentials";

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
  | "module-read-only"
  // Feature 012: adding conditions of an extension's rule kind without its license for changes.
  | "module-not-entitled";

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
