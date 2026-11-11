/**
 * Seats (feature 009, US4, research R8): Org Owners assign a paid module's seats on License and modules. Assigning
 * takes an advisory lock on the org and module, so two concurrent assignments can't both take the last seat. Seats
 * never take part in invitations, role grants or team changes (FR-031), and a seat goes with its holder's
 * membership through the foreign key's cascade.
 */
import "server-only";

import { and, count, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apps } from "../../db/schema/apps";
import { orgMembers } from "../../db/schema/identity";
import { moduleSeats } from "../../db/schema/license";
import { CorePlatformAdminError } from "../auth/admin";
import { type Access, accessContext } from "../authz/access";
import { actorFor, requireAllowed } from "../authz/admin";
import { actorOfIdentity, invalidMessage, notFound, orgOfAccess, recordChange } from "../directory/common";
import { licensingForAuth } from "./internals";
import { orgLicensing } from "./org-licensing";

const input = z.object({ moduleId: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/), userId: z.uuid() });

/** Serializes seat and App-limit changes for one org and module (research R8, R9). */
export async function lockModule(db: CorePlatformDatabase, orgId: string, moduleId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`license:${orgId}:${moduleId}`}, 0))`);
}

function parsed(value: unknown) {
  const result = input.safeParse(value);
  if (!result.success) throw notFound();
  return result.data;
}

/** Gives a member one of the module's seats. Assigning a seat they hold already changes nothing. */
export async function assignSeat(access: Access, value: { moduleId: string; userId: string }): Promise<void> {
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:license:manage");
  const { moduleId, userId } = parsed(value);
  const db = licensingForAuth(accessContext(access).internals.auth).directory.db;
  const person = access.identity.principal;
  await db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    await lockModule(t, orgId, moduleId);
    const [member] = await t
      .select({ id: orgMembers.id })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId), eq(orgMembers.status, "active")));
    if (!member) throw notFound();
    const limit = (await orgLicensing(t, orgId)).modules.get(moduleId)?.limits.seats;
    if (limit === undefined) throw invalidMessage("This module has no seat limit, so it doesn't use seats.");
    const where = and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.moduleId, moduleId));
    const [held] = await t
      .select({ userId: moduleSeats.userId })
      .from(moduleSeats)
      .where(and(where, eq(moduleSeats.userId, userId)));
    if (held) return;
    const [{ used } = { used: 0 }] = await t.select({ used: count() }).from(moduleSeats).where(where);
    if (Number(used) >= limit) {
      throw new CorePlatformAdminError(
        "seat-limit",
        `All ${limit} seats are assigned. Release one, or add seats to the license.`,
      );
    }
    await t
      .insert(moduleSeats)
      .values({ orgId, moduleId, userId, assignedBy: person.type === "user" ? person.userId : null })
      .onConflictDoNothing();
    await recordChange(t, {
      action: "seat.assigned",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Seat",
      resourceId: userId,
      details: { module: moduleId, user: userId },
    });
  });
}

/** Releases a member's seat. */
export async function releaseSeat(access: Access, value: { moduleId: string; userId: string }): Promise<void> {
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:license:manage");
  const { moduleId, userId } = parsed(value);
  const db = licensingForAuth(accessContext(access).internals.auth).directory.db;
  await db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const [row] = await t
      .delete(moduleSeats)
      .where(and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.moduleId, moduleId), eq(moduleSeats.userId, userId)))
      .returning({ userId: moduleSeats.userId });
    if (!row) throw notFound();
    await recordChange(t, {
      action: "seat.released",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Seat",
      resourceId: userId,
      details: { module: moduleId, user: userId },
    });
  });
}

/** A person's seats in the org, read before their membership goes, for that change's audit (research R8). */
export async function seatsOf(db: CorePlatformDatabase, orgId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ moduleId: moduleSeats.moduleId })
    .from(moduleSeats)
    .where(and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.userId, userId)));
  return rows.map((row) => row.moduleId).sort();
}

/**
 * The App limit (FR-033, research R9): turning a paid module on in an App is refused at its limit, and while it's
 * read-only. Takes the same advisory lock as seats, so two concurrent enables can't both pass. Run it in the
 * enabling transaction. Free modules and App creation without the module are never limited.
 */
export async function refuseOverAppLimit(
  db: CorePlatformDatabase,
  orgId: string,
  module: { id: string; label: string },
  appId: string | null,
) {
  await lockModule(db, orgId, module.id);
  const derived = (await orgLicensing(db, orgId)).modules.get(module.id);
  if (derived?.stage === "read-only") {
    throw new CorePlatformAdminError(
      "module-read-only",
      `${module.label} is read-only until the license is renewed, so it can't be turned on in more Apps.`,
    );
  }
  const limit = derived?.limits.apps;
  if (limit === undefined) return;
  const using = await db
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt), sql`${apps.enabledModules} ? ${module.id}`));
  if (using.filter((row) => row.id !== appId).length >= limit) {
    throw new CorePlatformAdminError(
      "app-limit",
      `${module.label} is on in ${limit === 1 ? "1 App" : `${limit} Apps`}, its license's limit. Turn it off in another App, or add Apps to the license.`,
    );
  }
}
