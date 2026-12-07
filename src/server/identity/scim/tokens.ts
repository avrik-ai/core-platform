/**
 * SCIM tokens: each is one SCIM connection, whose provisioning domain is its org. A token is shown once; only its prefix
 * and SHA-256 hash are stored. Creating one needs a verified email domain, since its identity provider may manage only
 * people in the org's verified domains. Revoking one stops it at once and releases its people and teams, so the console
 * can change them again.
 */
import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import { scimTokens } from "../../../db/schema/scim";
import type { ExtensionActor } from "../../extensions/types";
import { verifiedDomains } from "../domains";
import { RouteError } from "../route-error";
import { authBaseURL, services, verifiedRows } from "../services";
import { connectionOf } from "./connection";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const LOWER = "abcdefghijklmnopqrstuvwxyz0123456789";
const ALPHANUMERIC = `${LOWER}ABCDEFGHIJKLMNOPQRSTUVWXYZ`;
/** Like API keys, with their own prefix, so neither can be mistaken for the other. */
const TOKEN_FORMAT = /^scim_([a-z0-9]{8})_([A-Za-z0-9]{32})$/;
const NAME = /^[^\p{Cc}]{1,200}$/u;

export type ScimTokenRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

function randomString(alphabet: string, length: number): string {
  let value = "";
  for (let index = 0; index < length; index++) value += alphabet[randomInt(alphabet.length)];
  return value;
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function hashesMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The SCIM base address an identity provider is given. */
export function scimBaseUrl(): string {
  return `${new URL(authBaseURL()).origin}/api/core-platform/v1/scim/v2`;
}

export async function listScimTokens(orgId: string): Promise<ScimTokenRow[]> {
  const rows = await services()
    .db.select()
    .from(scimTokens)
    .where(eq(scimTokens.orgId, orgId))
    .orderBy(desc(scimTokens.createdAt), desc(scimTokens.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.tokenPrefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }));
}

/** Creates a token for the org. The token is in the result and nowhere else. */
export async function createScimToken(
  actor: ExtensionActor,
  orgId: string,
  input: Record<string, unknown>,
): Promise<{ id: string; token: string; baseUrl: string }> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!NAME.test(name)) throw new RouteError("invalid", "Enter a name of up to 200 characters.");
  if ((await verifiedDomains(orgId)).size === 0) {
    throw new RouteError(
      "invalid",
      "Verify one of the org's email domains first. SCIM provisions only people in the org's verified domains.",
    );
  }
  const prefix = `scim_${randomString(LOWER, 8)}`;
  const token = `${prefix}_${randomString(ALPHANUMERIC, 32)}`;
  const [row] = await services()
    .db.insert(scimTokens)
    .values({ orgId, name, tokenPrefix: prefix, tokenHash: hashToken(token) })
    .returning({ id: scimTokens.id });
  const id = String(row?.id);
  await services().audit.record(actor, {
    action: "platform:scim:token-created",
    orgId,
    resource: { type: "ScimToken", id },
    details: { name, prefix },
  });
  return { id, token, baseUrl: scimBaseUrl() };
}

/**
 * Replaces a token's secret and keeps its connection: the people and teams it provisioned stay managed by it, so the
 * identity provider, given the new token, goes on updating and deactivating them. The old secret stops working at
 * once. Revoking a token and creating another makes a new connection instead, which doesn't take over the first
 * one's people: later deactivations at the identity provider would never reach them.
 */
export async function replaceScimToken(
  actor: ExtensionActor,
  orgId: string,
  id: string,
): Promise<{ id: string; token: string; baseUrl: string }> {
  const prefix = `scim_${randomString(LOWER, 8)}`;
  const token = `${prefix}_${randomString(ALPHANUMERIC, 32)}`;
  const replaced = await services()
    .db.update(scimTokens)
    .set({ tokenPrefix: prefix, tokenHash: hashToken(token) })
    .where(and(eq(scimTokens.id, id), eq(scimTokens.orgId, orgId), isNull(scimTokens.revokedAt)))
    .returning({ id: scimTokens.id });
  if (replaced.length === 0) {
    const [existing] = await services()
      .db.select({ id: scimTokens.id })
      .from(scimTokens)
      .where(and(eq(scimTokens.id, id), eq(scimTokens.orgId, orgId)));
    if (!existing) throw new RouteError("not_found");
    throw new RouteError("invalid", "This token was revoked, and its people are no longer managed. Create a new one.");
  }
  await services().audit.record(actor, {
    action: "platform:scim:token-replaced",
    orgId,
    resource: { type: "ScimToken", id },
    details: { prefix },
  });
  return { id, token, baseUrl: scimBaseUrl() };
}

/** Revokes a token of the org: it stops working at once, and its people and teams are no longer managed. */
export async function revokeScimToken(actor: ExtensionActor, orgId: string, id: string): Promise<void> {
  const revoked = await services()
    .db.update(scimTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(scimTokens.id, id), eq(scimTokens.orgId, orgId), isNull(scimTokens.revokedAt)))
    .returning({ id: scimTokens.id });
  if (revoked.length === 0) {
    const [existing] = await services()
      .db.select({ id: scimTokens.id })
      .from(scimTokens)
      .where(and(eq(scimTokens.id, id), eq(scimTokens.orgId, orgId)));
    if (!existing) throw new RouteError("not_found");
    return;
  }
  await services().provisioning.release(orgId, connectionOf(id));
  await services().audit.record(actor, {
    action: "platform:scim:token-revoked",
    orgId,
    resource: { type: "ScimToken", id },
  });
}

/** The connection a bearer token belongs to, or null if it's malformed, unknown or revoked. */
export async function verifyScimToken(token: string): Promise<{ id: string; orgId: string } | null> {
  const match = TOKEN_FORMAT.exec(token);
  if (!match) return null;
  // The whole record, whose seal is checked: a hash written in with SQL opens nothing.
  const [row] = await verifiedRows(
    scimTokens,
    await services()
      .db.select()
      .from(scimTokens)
      .where(eq(scimTokens.tokenPrefix, `scim_${match[1]}`)),
  );
  if (!row || row.revokedAt || !hashesMatch(row.tokenHash, hashToken(token))) return null;
  return { id: row.id, orgId: row.orgId };
}

/** The bearer token of a request's `Authorization` header. */
export const bearerToken = (headers: Headers | undefined | null) =>
  /^Bearer\s+(\S+)$/i.exec(headers?.get("authorization") ?? "")?.[1] ?? null;
