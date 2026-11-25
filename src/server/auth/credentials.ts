/**
 * Service account keys and personal tokens (US4, FR-022 to FR-022c, FR-025, research R13). Both live in feature 002's
 * `api_keys`, as `acp_<8>_<32>`: the prefix finds the row, and only a SHA-256 of the whole key is stored, compared in
 * constant time. This module has no Better Auth import, so the operator CLI can use it without bundling Better Auth.
 */
import "server-only";

import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { signInRequirements } from "../../db/schema/sign-in-requirements";
import { consumeKeyRate } from "../keys/rate";
import { rowVerifies } from "../trust/verify";
import type { RequestIdentity } from "./identity";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const LOWER = "abcdefghijklmnopqrstuvwxyz0123456789";
const ALPHANUMERIC = `${LOWER}ABCDEFGHIJKLMNOPQRSTUVWXYZ`;
const KEY_FORMAT = /^acp_([a-z0-9]{8})_([A-Za-z0-9]{32})$/;
/** A personal token in an SSO-required org stops working this long after its owner's last SSO sign-in (FR-022c). */
export const SSO_FRESHNESS_DAYS = 30;

function randomString(alphabet: string, length: number): string {
  let value = "";
  for (let index = 0; index < length; index++) value += alphabet[randomInt(alphabet.length)];
  return value;
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A new key: shown once, then only its prefix and hash are kept. 32 base62 characters is about 190 random bits. */
export function generateKey(kind: "acp" | "acb" = "acp"): { key: string; prefix: string; hash: string } {
  const prefix = `${kind}_${randomString(LOWER, 8)}`;
  const key = `${prefix}_${randomString(ALPHANUMERIC, 32)}`;
  return { key, prefix, hash: hashKey(key) };
}

/** The stored prefix of a well-formed key, or null. */
export function parseKey(value: string): { prefix: string } | null {
  const match = KEY_FORMAT.exec(value);
  return match ? { prefix: `acp_${match[1]}` } : null;
}

export function hashesMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether any of the org's domains has a sign-in requirement (feature 012, research R5). */
export async function orgRequiresSso(db: CorePlatformDatabase, orgId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: signInRequirements.id })
    .from(signInRequirements)
    .where(eq(signInRequirements.orgId, orgId))
    .limit(1);
  return Boolean(row);
}

export type VerifiedCredential = {
  keyId: string;
  keyName: string;
  keyPrefix: string;
  via: "api_key" | "personal_token";
  orgId: string;
  appId: string | null;
  principal:
    | { type: "user"; userId: string; email: string; name: string }
    | { type: "service_account"; serviceAccountId: string; name: string };
};

/**
 * The identity a key or personal token stands for, or null if it's malformed, unknown, revoked, expired, or its owner
 * no longer has access: a removed or disabled service account, a removed or suspended person, a membership that has
 * ended, a removed org or App, or a personal token in an SSO-required org that fails FR-022c.
 */
export async function verifyCredential(db: CorePlatformDatabase, value: string): Promise<VerifiedCredential | null> {
  const parsed = parseKey(value);
  if (!parsed) return null;
  const [key] = await db.select().from(apiKeys).where(eq(apiKeys.keyPrefix, parsed.prefix));
  // Hash anyway, so a missing key takes as long as a wrong one.
  const hash = hashKey(value);
  if (!key || !hashesMatch(key.keyHash, hash)) return null;
  // A key row added or changed with SQL doesn't verify, so a hash someone wrote in doesn't open anything.
  if (!(await rowVerifies(db, apiKeys, key))) return null;
  const now = new Date();
  if (key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= now.getTime())) return null;

  const [org] = await db.select().from(orgs).where(eq(orgs.id, key.orgId));
  if (!(await rowVerifies(db, orgs, org)) || !org || org.removedAt) return null;
  if (key.appId) {
    const [app] = await db.select().from(apps).where(eq(apps.id, key.appId));
    if (!(await rowVerifies(db, apps, app)) || !app || app.removedAt) return null;
  }

  let principal: VerifiedCredential["principal"];
  if (key.serviceAccountId) {
    const [account] = await db.select().from(serviceAccounts).where(eq(serviceAccounts.id, key.serviceAccountId));
    if (!(await rowVerifies(db, serviceAccounts, account))) return null;
    if (!account || account.removedAt || account.status !== "active") return null;
    principal = { type: "service_account", serviceAccountId: key.serviceAccountId, name: account.name };
  } else if (key.userId) {
    const [user] = await db.select().from(users).where(eq(users.id, key.userId));
    const [membership] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.userId, key.userId), eq(orgMembers.orgId, key.orgId)));
    if (!(await rowVerifies(db, users, user)) || !(await rowVerifies(db, orgMembers, membership))) return null;
    const owner =
      user && membership
        ? {
            email: user.email,
            name: user.name,
            status: user.status,
            removedAt: user.removedAt,
            membership: membership.status,
            lastSsoAt: membership.lastSsoAt,
          }
        : undefined;
    if (!owner || owner.removedAt || owner.status !== "active" || owner.membership !== "active") return null;
    if (await orgRequiresSso(db, key.orgId)) {
      const freshSince = now.getTime() - SSO_FRESHNESS_DAYS * 24 * 60 * 60 * 1000;
      if (!key.createdWithSso || !owner.lastSsoAt || owner.lastSsoAt.getTime() < freshSince) return null;
    }
    principal = { type: "user", userId: key.userId, email: owner.email, name: owner.name };
  } else {
    return null;
  }

  // At most once a minute, so a busy key doesn't write on every request.
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > 60_000) {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiKeys.id, key.id),
          or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, new Date(now.getTime() - 60_000))),
        ),
      );
  }
  return {
    keyId: key.id,
    keyName: key.name,
    keyPrefix: key.keyPrefix,
    via: key.userId ? "personal_token" : "api_key",
    orgId: key.orgId,
    appId: key.appId,
    principal,
  };
}

/**
 * authenticateRequest's resolver for `Bearer acp_…`: the key's identity, or null. A service account key counts against
 * its request limit, and throws RateLimitedError over it, before anything is authorized (feature 008, FR-013a).
 * Personal tokens aren't limited.
 */
export async function resolveKeyIdentity(db: CorePlatformDatabase, value: string): Promise<RequestIdentity | null> {
  const credential = await verifyCredential(db, value);
  if (!credential) return null;
  if (credential.principal.type === "service_account") await consumeKeyRate(db, credential.keyId);
  return {
    principal: credential.principal,
    orgId: credential.orgId,
    appId: credential.appId,
    via: credential.via,
    credentialId: credential.keyId,
    ...(credential.principal.type === "service_account"
      ? { credentialLabel: { name: credential.keyName, prefix: credential.keyPrefix } }
      : {}),
  };
}

/** An `Authorization: Bearer acp_…` value, if the request has one. */
export function bearerKey(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(acp_\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
