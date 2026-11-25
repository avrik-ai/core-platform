/** Teams and team memberships (data-model.md). */
import { sql } from "drizzle-orm";
import { check, foreignKey, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, removedAt, seal, updatedAt } from "./columns";
import { orgMembers, orgs } from "./identity";

export const teams = corePlatform.table(
  "teams",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    description: text("description"),
    /** The provisioning connection that manages this team, "<extension>:<connection id>", or null (feature 012). */
    managedBy: text("managed_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("teams_name_valid", t.name),
    check("teams_managed_by_valid", sql`${t.managedBy} ~ '^[a-z0-9-]{1,63}:[A-Za-z0-9_-]{1,100}$'`),
    maxLengthCheck("teams_description_length", t.description, 1000),
    uniqueIndex("teams_org_name_unique").on(t.orgId, sql`lower(${t.name})`).where(sql`${t.removedAt} is null`),
    unique("teams_id_org_unique").on(t.id, t.orgId),
  ],
);

export const teamMembers = corePlatform.table(
  "team_members",
  {
    id: id(),
    teamId: uuid("team_id").notNull(),
    orgId: uuid("org_id").notNull(),
    userId: uuid("user_id").notNull(),
    createdAt: createdAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    foreignKey({
      name: "team_members_team_same_org_fk",
      columns: [t.teamId, t.orgId],
      foreignColumns: [teams.id, teams.orgId],
    }),
    // Requires the user to be a member of the team's org (FR-009), and leaves with that membership (FR-010).
    foreignKey({
      name: "team_members_org_member_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [orgMembers.orgId, orgMembers.userId],
    }).onDelete("cascade"),
    unique("team_members_team_user_unique").on(t.teamId, t.userId),
  ],
);
