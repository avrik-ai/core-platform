/**
 * The session limits (FR-006, SC-010, research R4). Better Auth slides `expiresAt` forward by the maximum lifetime at
 * most every 15 minutes of activity, so the last activity is `expiresAt` minus that lifetime, to within 15 minutes.
 */
import "server-only";

export type SessionLimits = { idleMs: number; maxMs: number };

export function sessionExpired(
  session: { createdAt: Date; expiresAt: Date },
  limits: SessionLimits,
  now: Date,
): boolean {
  const lastActive = session.expiresAt.getTime() - limits.maxMs;
  return (
    now.getTime() - session.createdAt.getTime() >= limits.maxMs ||
    now.getTime() - lastActive >= limits.idleMs ||
    session.expiresAt.getTime() <= now.getTime()
  );
}
