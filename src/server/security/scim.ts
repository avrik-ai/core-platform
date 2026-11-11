/** SCIM tokens (feature 007, FR-033a), authorized with platform:sso:manage, over feature 003's functions. */
import "server-only";

import { createScimToken, listScimTokens, revokeScimToken } from "../auth/admin";
import type { Access } from "../authz/access";
import { atomically, authorizedContext } from "./context";

export type ScimConnectionRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export async function listScimConnections(access: Access): Promise<ScimConnectionRow[]> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  return (await listScimTokens(context, { orgId })).map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }));
}

/** Creates a SCIM token. The token and the SCIM base URL are returned once. */
export async function createScimConnection(access: Access, input: { name: string }) {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  const { id, token, baseUrl } = await atomically(context, (tx) => createScimToken(tx, { orgId, name: input.name }));
  return { id, token, baseUrl };
}

export async function revokeScimConnection(access: Access, input: { id: string }): Promise<void> {
  const { orgId, context } = await authorizedContext(access, "platform:sso:manage");
  await atomically(context, (tx) => revokeScimToken(tx, { orgId, id: input.id }));
}
