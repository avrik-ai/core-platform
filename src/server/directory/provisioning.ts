/**
 * The provisioning API (feature 012, research R6, contracts/extensions.md › Provisioning): how an extension's
 * directory provisioning, such as SCIM, changes an org's people and teams. core owns the writes and their side effects:
 * memberships start with no roles, ending one ends the person's sessions in that org, personal tokens and seats (the
 * membership's foreign keys cascade), and every change is audited with the connection as its source. Nothing here
 * creates role assignments (constitution Principle II).
 *
 * The connection is "<extension>:<connection id>", and must belong to the extension the API was given to. An
 * extension may pass one of its own declared audit actions for each change; otherwise core's names are used.
 */
import "server-only";

import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments, roles } from "../../db/schema/access";
import { auditLog } from "../../db/schema/audit";
import { sessions } from "../../db/schema/auth";
import { orgMembers, users } from "../../db/schema/identity";
import { moduleSeats } from "../../db/schema/license";
import { teamMembers, teams } from "../../db/schema/teams";
import { markAudit } from "../audit/authentic";
import { requirementFor } from "../auth/requirements";
import type { Extension } from "../extensions/types";

/** An audit action an extension declared, to record a change under its own name. */
export type ProvisioningAudit = { action?: string };

export type ProvisioningApi = {
  /** Creates the membership with no roles, managed by `connection`. Refused for an email another org requires. */
  addMember(orgId: string, userId: string, connection: string, audit?: ProvisioningAudit): Promise<void>;
  updateMember(
    orgId: string,
    userId: string,
    connection: string,
    input: { email?: string; name?: string },
    audit?: ProvisioningAudit,
  ): Promise<void>;
  /** Ends the membership, and the person's sessions in that org, personal tokens and seats, at once. */
  endMember(orgId: string, userId: string, connection: string, audit?: ProvisioningAudit): Promise<void>;
  /** Creates or updates a team managed by `connection`, with exactly these members. */
  upsertTeam(
    orgId: string,
    connection: string,
    team: { teamId?: string | null; name: string; memberIds: string[] },
    audit?: ProvisioningAudit,
  ): Promise<{ teamId: string }>;
  removeTeam(orgId: string, connection: string, teamId: string, audit?: ProvisioningAudit): Promise<void>;
  /** Clears the managed marks of a revoked connection, so the console can change those members and teams again. */
  release(orgId: string, connection: string): Promise<void>;
};

export class ProvisioningError extends Error {
  constructor(
    readonly code: "invalid" | "not-found",
    message: string,
  ) {
    super(message);
    this.name = "ProvisioningError";
  }
}

const CONNECTION = /^[a-z0-9-]{1,63}:[A-Za-z0-9_-]{1,100}$/;

/** A team name that doesn't clash with one of the org's teams, since names are unique in an org. */
async function freeTeamName(db: CorePlatformDatabase, orgId: string, name: string, teamId: string | null) {
  for (let attempt = 1; attempt < 50; attempt++) {
    const candidate = attempt === 1 ? name : `${name} (${attempt})`.slice(0, 200);
    const [clash] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.orgId, orgId), sql`lower(${teams.name}) = lower(${candidate})`, isNull(teams.removedAt)));
    if (!clash || clash.id === teamId) return candidate;
  }
  return `${name} (${Date.now()})`.slice(0, 200);
}

/** The provisioning API for one extension. */
export function createProvisioningApi(db: CorePlatformDatabase, extension: Extension): ProvisioningApi {
  const declared = new Set(Object.keys(extension.authorization.auditActions ?? {}));
  const check = (connection: string) => {
    if (!CONNECTION.test(connection) || !connection.startsWith(`${extension.id}:`)) {
      throw new ProvisioningError("invalid", `the connection must be named "${extension.id}:<connection id>"`);
    }
  };
  const record = async (
    orgId: string,
    connection: string,
    fallback: string,
    audit: ProvisioningAudit | undefined,
    resource: { type: string; id: string },
    details: Record<string, unknown>,
  ) => {
    const action = audit?.action ?? fallback;
    if (audit?.action && !declared.has(audit.action)) {
      throw new ProvisioningError("invalid", `the audit action "${audit.action}" isn't one the extension declares`);
    }
    await db.insert(auditLog).values(
      await markAudit(db, {
        kind: "admin_change",
        orgId,
        actorType: "system",
        actorLabel: connection,
        action,
        resourceType: resource.type,
        resourceId: resource.id,
        source: connection,
        details,
      }),
    );
  };

  return {
    async addMember(orgId, userId, connection, audit) {
      check(connection);
      const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
      if (!user) throw new ProvisioningError("not-found", "Not found");
      const requirement = await requirementFor(db, user.email);
      if (requirement && requirement.orgId !== orgId) {
        throw new ProvisioningError("invalid", `${user.email} is in a domain another org requires`);
      }
      const added = await db
        .insert(orgMembers)
        .values({ orgId, userId, status: "active", managedBy: connection })
        .onConflictDoUpdate({
          target: [orgMembers.orgId, orgMembers.userId],
          set: { managedBy: connection },
        })
        .returning({ id: orgMembers.id });
      if (added.length > 0) {
        await record(
          orgId,
          connection,
          "platform:provisioning:member-added",
          audit,
          { type: "User", id: userId },
          {
            userId,
          },
        );
      }
    },

    async updateMember(orgId, userId, connection, input, audit) {
      check(connection);
      const [member] = await db
        .select({ id: orgMembers.id })
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId), eq(orgMembers.managedBy, connection)));
      if (!member) throw new ProvisioningError("not-found", "Not found");
      const changes: { email?: string; name?: string } = {};
      if (input.email !== undefined) {
        const requirement = await requirementFor(db, input.email);
        if (requirement && requirement.orgId !== orgId) {
          throw new ProvisioningError("invalid", `${input.email} is in a domain another org requires`);
        }
        changes.email = input.email;
      }
      if (input.name !== undefined) changes.name = input.name;
      if (Object.keys(changes).length === 0) return;
      await db.update(users).set(changes).where(eq(users.id, userId));
      await record(
        orgId,
        connection,
        "platform:provisioning:member-updated",
        audit,
        { type: "User", id: userId },
        {
          userId,
          fields: Object.keys(changes),
        },
      );
    },

    async endMember(orgId, userId, connection, audit) {
      check(connection);
      // As in the console (docs/directory.md): the org's last Org Owner stays, whoever asks. Ending them would delete
      // their roles and could leave nobody able to manage the org.
      const owners = await db
        .select({ userId: roleAssignments.userId })
        .from(roleAssignments)
        // The built-in Org Owner role, by its key: this file stays free of the authorization engine's imports.
        .innerJoin(
          roles,
          and(eq(roles.id, roleAssignments.roleId), isNull(roles.orgId), eq(roles.builtinKey, "platform:org-owner")),
        )
        .innerJoin(
          orgMembers,
          and(
            eq(orgMembers.orgId, roleAssignments.orgId),
            eq(orgMembers.userId, roleAssignments.userId),
            eq(orgMembers.status, "active"),
          ),
        )
        .where(and(eq(roleAssignments.orgId, orgId), isNull(roleAssignments.appId)));
      if (owners.some((row) => row.userId === userId) && !owners.some((row) => row.userId !== userId)) {
        throw new ProvisioningError(
          "invalid",
          "this person is the org's last Org Owner; assign another Org Owner before ending their membership",
        );
      }
      const seats = (
        await db
          .select({ moduleId: moduleSeats.moduleId })
          .from(moduleSeats)
          .where(and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.userId, userId)))
      )
        .map((row) => row.moduleId)
        .sort();
      // The membership's foreign keys also delete the person's team memberships, role assignments, personal tokens
      // and seats in this org (feature 002); sessions lose it as their current org (FR-020 of 003).
      const removed = await db
        .delete(orgMembers)
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
        .returning({ id: orgMembers.id });
      await db
        .update(sessions)
        .set({ activeOrgId: null })
        .where(and(eq(sessions.userId, userId), eq(sessions.activeOrgId, orgId)));
      if (removed.length > 0) {
        await record(
          orgId,
          connection,
          "platform:provisioning:member-ended",
          audit,
          { type: "User", id: userId },
          {
            userId,
            // Whatever action the extension names it by, this is a membership's end (extensions/services.ts, join).
            membership: "ended",
            ...(seats.length > 0 ? { releasedSeats: seats } : {}),
          },
        );
      }
    },

    async upsertTeam(orgId, connection, team, audit) {
      check(connection);
      const name = team.name.trim().slice(0, 200) || "Provisioned team";
      let teamId = team.teamId ?? null;
      if (teamId) {
        const [existing] = await db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(and(eq(teams.id, teamId), eq(teams.orgId, orgId), isNull(teams.removedAt)));
        if (!existing) teamId = null;
        else {
          await db
            .update(teams)
            .set({
              managedBy: connection,
              ...(existing.name !== name ? { name: await freeTeamName(db, orgId, name, teamId) } : {}),
            })
            .where(eq(teams.id, teamId));
        }
      }
      if (!teamId) {
        const [created] = await db
          .insert(teams)
          .values({ orgId, name: await freeTeamName(db, orgId, name, null), managedBy: connection })
          .returning({ id: teams.id });
        teamId = String(created?.id);
      }
      const members = team.memberIds.length
        ? (
            await db
              .select({ userId: orgMembers.userId })
              .from(orgMembers)
              .where(and(eq(orgMembers.orgId, orgId), inArray(orgMembers.userId, team.memberIds)))
          ).map((row) => row.userId)
        : [];
      if (members.length > 0) {
        await db
          .insert(teamMembers)
          .values(members.map((userId) => ({ teamId: teamId as string, orgId, userId })))
          .onConflictDoNothing();
      }
      await db
        .delete(teamMembers)
        .where(
          and(eq(teamMembers.teamId, teamId), members.length > 0 ? notInArray(teamMembers.userId, members) : sql`true`),
        );
      await record(
        orgId,
        connection,
        "platform:provisioning:team-synced",
        audit,
        { type: "Team", id: teamId },
        {
          teamId,
          members: members.length,
        },
      );
      return { teamId };
    },

    async removeTeam(orgId, connection, teamId, audit) {
      check(connection);
      const removed = await db
        .update(teams)
        .set({ removedAt: new Date() })
        .where(
          and(eq(teams.id, teamId), eq(teams.orgId, orgId), eq(teams.managedBy, connection), isNull(teams.removedAt)),
        )
        .returning({ id: teams.id });
      if (removed.length === 0) return;
      await db.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
      await record(
        orgId,
        connection,
        "platform:provisioning:team-removed",
        audit,
        { type: "Team", id: teamId },
        {
          teamId,
        },
      );
    },

    async release(orgId, connection) {
      check(connection);
      await db
        .update(orgMembers)
        .set({ managedBy: null })
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.managedBy, connection)));
      await db
        .update(teams)
        .set({ managedBy: null })
        .where(and(eq(teams.orgId, orgId), eq(teams.managedBy, connection)));
    },
  };
}
