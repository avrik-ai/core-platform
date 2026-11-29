/**
 * Backend credentials (research R15): installation-level keys that let Go and Python services read org bundles and
 * post decision records, nothing else. Stored as SHA-256 like feature 003's keys, compared in constant time.
 */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { backendCredentials } from "../../db/schema/authz";
import { markAudit } from "../audit/authentic";
import { CorePlatformAdminError } from "../auth/admin";
import { generateKey, hashesMatch, hashKey } from "../auth/credentials";
import { loadVerifiedState } from "../trust/state";
import { keysOf, rowVerifies } from "../trust/verify";

const FORMAT = /^acb_([a-z0-9]{8})_[A-Za-z0-9]{32}$/;

export type BackendCredential = { id: string; name: string };

/** The credential behind an `Authorization: Bearer acb_…` header, or null. */
export async function verifyBackendCredential(
  db: CorePlatformDatabase,
  request: Request,
): Promise<BackendCredential | null> {
  const header = request.headers.get("authorization") ?? "";
  const key = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  const match = key ? FORMAT.exec(key) : null;
  if (!key || !match) return null;
  const [row] = await db
    .select()
    .from(backendCredentials)
    .where(and(eq(backendCredentials.keyPrefix, `acb_${match[1]}`), isNull(backendCredentials.revokedAt)));
  if (!row || !hashesMatch(row.keyHash, hashKey(key))) return null;
  // A credential row added or changed with SQL isn't one the platform made (docs/security.md).
  if (!(await rowVerifies(db, backendCredentials, row))) return null;
  // A credential that was revoked and put back from an older copy verifies on its own; the installation's state doesn't.
  if ((await loadVerifiedState(db, await keysOf(db), "install")).locked) return null;
  // At most once a minute, so a busy service doesn't write on every request.
  const now = new Date();
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
    await db.update(backendCredentials).set({ lastUsedAt: now }).where(eq(backendCredentials.id, row.id));
  }
  return { id: row.id, name: row.name };
}

async function audit(db: CorePlatformDatabase, action: string, credential: { id: string; name: string }) {
  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: "admin_change",
      orgId: null,
      actorType: "system",
      actorLabel: "core-platform CLI",
      action,
      resourceType: "platform::BackendCredential",
      resourceId: credential.id,
      source: "cli",
      details: { name: credential.name },
    }),
  );
}

/** Creates a credential. The key is returned once and never stored. */
export async function createBackendCredential(db: CorePlatformDatabase, input: { name: string }) {
  const name = input.name.trim();
  if (!name || name.length > 200)
    throw new CorePlatformAdminError("invalid", "A name of 1 to 200 characters is required.");
  const { key, prefix, hash } = generateKey("acb");
  const id = newId();
  try {
    await db.insert(backendCredentials).values({ id, name, keyPrefix: prefix, keyHash: hash });
  } catch (error) {
    if (
      (error as { cause?: { code?: string }; code?: string }).code === "23505" ||
      (error as { cause?: { code?: string } }).cause?.code === "23505"
    ) {
      throw new CorePlatformAdminError("taken", `A backend credential named "${name}" already exists.`);
    }
    throw error;
  }
  await audit(db, "platform:backend-key:created", { id, name });
  return { id, name, prefix, key };
}

export async function listBackendCredentials(db: CorePlatformDatabase) {
  return db
    .select({
      id: backendCredentials.id,
      name: backendCredentials.name,
      prefix: backendCredentials.keyPrefix,
      createdAt: backendCredentials.createdAt,
      lastUsedAt: backendCredentials.lastUsedAt,
      revokedAt: backendCredentials.revokedAt,
    })
    .from(backendCredentials)
    .orderBy(backendCredentials.createdAt);
}

export async function revokeBackendCredential(db: CorePlatformDatabase, input: { id: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(input.id)) throw new CorePlatformAdminError("not-found", "Not found");
  const [row] = await db
    .update(backendCredentials)
    .set({ revokedAt: new Date() })
    .where(and(eq(backendCredentials.id, input.id), isNull(backendCredentials.revokedAt)))
    .returning({ id: backendCredentials.id, name: backendCredentials.name });
  if (!row) throw new CorePlatformAdminError("not-found", "Not found");
  await audit(db, "platform:backend-key:revoked", row);
}
