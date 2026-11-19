/**
 * The schemas of feature 005's route descriptions (feature 008, research R8): what each directory route takes and
 * answers. Response schemas follow the server functions' return types exactly; dates are ISO strings in JSON.
 */
import "server-only";

import { z } from "zod";

import { SLUG_PATTERN } from "../../db/schema/columns";
import { AUDIT_RETENTION_DAYS, ORG_MEMBER_STATUSES, PRINCIPAL_TYPES } from "../../db/schema/constants";
import { pageQuery } from "../api/paging";
import { INVITE_BATCH_LIMIT } from "./invitations";
import { locale, timezone } from "./orgs";

const iso = z.iso.datetime({ offset: true });
const imageLink = z.string().meta({ description: "A signed link to the image, valid for an hour; null for none." });
const base = z.string().meta({ description: "Send back unchanged with a change, to refuse it if the record changed." });
const name = z.string().trim().min(1).max(200);
const slug = z.string().trim().regex(new RegExp(SLUG_PATTERN));
const description = z.string().trim().max(1000).nullable().optional();
const named = z.strictObject({ id: z.uuid(), name: z.string() });

// Path parameters.

export const idParams = z.object({ id: z.uuid() });
export const userParams = z.object({ userId: z.uuid() });
export const orgParams = z.object({ orgId: z.uuid() });
export const tokenParams = z.object({
  token: z.string().meta({ description: "The secret from the invitation link." }),
});
export const moduleParams = z.object({ id: z.uuid(), moduleId: z.string() });
export const teamMemberParams = z.object({ id: z.uuid(), userId: z.uuid() });

export const baseQuery = z.object({ base });
export const searchQuery = pageQuery.extend({ q: z.string().max(200).optional() });

// Members and invitations.

const memberRole = z
  .strictObject({
    roleId: z.uuid(),
    name: z.string(),
    appId: z.uuid().nullable(),
    appName: z.string().nullable(),
    via: z.enum(["direct", "team"]),
    teamName: z.string().optional(),
  })
  .meta({ id: "DirectoryMemberRole" });

export const memberSchema = z
  .strictObject({
    kind: z.enum(["member", "invitation"]),
    id: z.uuid().meta({ description: "The user id for a member, the invitation id for an invitation." }),
    name: z.string().nullable(),
    email: z.string(),
    image: imageLink.nullable(),
    status: z.enum(["active", "suspended", "invited", "expired", "email-failed"]),
    teams: z.array(named),
    roles: z.array(memberRole),
    managed: z.boolean().meta({ description: "True when the org's identity provider manages this membership." }),
    lastActiveAt: iso.nullable(),
    base,
    invitation: z
      .strictObject({
        invitedBy: z.uuid().nullable(),
        sourceAppId: z.uuid().nullable(),
        expiresAt: iso,
        skippedRoles: z.array(z.object({ roleId: z.uuid(), appId: z.uuid().nullable(), reason: z.string() })),
      })
      .optional(),
  })
  .meta({ id: "DirectoryMember", description: "A member of the org, or a pending invitation." });

export const memberListQuery = searchQuery.extend({
  status: z.enum(ORG_MEMBER_STATUSES).optional(),
  team: z.uuid().optional().meta({ description: "Only members of this team." }),
  role: z.uuid().optional().meta({ description: "Only members holding this role, directly or through a team." }),
});

export const memberChangeBody = z.object({ base: z.string().max(20) });

const roleEntry = z.object({ roleId: z.uuid(), appId: z.uuid().nullable() });

export const inviteBody = z.object({
  emails: z.array(z.email().max(320)).min(1).max(INVITE_BATCH_LIMIT),
  roles: z.array(roleEntry).max(20).optional(),
  message: z.string().trim().max(1000).optional(),
  appId: z.uuid().optional().meta({ description: "Invite from this App's Members tab: only roles in Apps." }),
});

export const inviteResults = z
  .strictObject({
    results: z.array(
      z.strictObject({
        email: z.string(),
        outcome: z.enum(["invited", "replaced", "added-to-app", "already-member", "reactivate-first"]),
        invitationId: z.uuid().optional(),
        emailFailed: z.boolean().optional(),
      }),
    ),
  })
  .meta({ id: "InviteResults" });

export const resentInvitation = z.strictObject({ id: z.uuid(), emailFailed: z.boolean() });

export const invitationLookup = z
  .discriminatedUnion("status", [
    z.strictObject({ status: z.literal("invalid") }),
    z.strictObject({
      status: z.literal("pending"),
      orgName: z.string(),
      inviterName: z.string().nullable(),
      email: z.string(),
      requiresSso: z.boolean(),
    }),
  ])
  .meta({
    id: "InvitationLookup",
    description: 'Every link that isn\'t pending answers "invalid", so no other state leaks.',
  });

export const acceptedInvitation = z.strictObject({
  orgId: z.uuid(),
  appId: z.uuid().nullable().meta({ description: "The App to open first, when the invitation names one." }),
  skippedRoles: z.number().int().nonnegative(),
});

// Apps and modules.

export const appSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    modules: z.array(z.string()).meta({ description: "The modules turned on in the App." }),
    base,
  })
  .meta({ id: "DirectoryApp" });

export const createAppBody = z.object({
  name,
  slug,
  description,
  modules: z.array(z.string().max(64)).max(100).optional(),
});

export const updateAppBody = z.object({ name: name.optional(), slug: slug.optional(), description, base });

export const removeAppQuery = z.object({
  confirm: z.string().meta({ description: "The App's name, typed exactly." }),
  base,
});

export const appMemberSchema = z
  .strictObject({
    principal: z.strictObject({ type: z.enum(PRINCIPAL_TYPES), id: z.uuid() }),
    name: z.string(),
    email: z.string().optional().meta({ description: "Only for callers who may see the directory or manage members." }),
    image: imageLink.nullable(),
    roles: z.array(
      z.strictObject({
        assignmentId: z.uuid(),
        roleId: z.uuid(),
        name: z.string(),
        scope: z.enum(["app", "org"]),
      }),
    ),
  })
  .meta({ id: "AppMember" });

export const appRoleSchema = z
  .strictObject({ id: z.uuid(), name: z.string(), scope: z.enum(["app", "app_only"]), builtIn: z.boolean() })
  .meta({ id: "AppRoleChoice" });

export const appPersonSchema = z
  .strictObject({
    type: z.enum(PRINCIPAL_TYPES),
    id: z.uuid(),
    name: z.string(),
    email: z.string().nullable(),
    image: imageLink.nullable(),
  })
  .meta({ id: "AppPersonMatch" });

export const orgModuleSchema = z
  .strictObject({ moduleId: z.string(), label: z.string(), description: z.string(), entitled: z.boolean() })
  .meta({ id: "OrgModule" });

export const appModuleSchema = z
  .strictObject({
    moduleId: z.string(),
    label: z.string(),
    description: z.string(),
    entitled: z.boolean(),
    enabled: z.boolean(),
    available: z.boolean().meta({ description: "False for a module the console no longer provides." }),
    hasSettings: z.boolean(),
  })
  .meta({ id: "AppModuleState" });

export const moduleSettingsSchema = z
  .strictObject({
    label: z.string(),
    jsonSchema: z.record(z.string(), z.unknown()).meta({ description: "The settings' JSON Schema, for the form." }),
    values: z.record(z.string(), z.unknown()),
    base,
    canEdit: z.boolean(),
  })
  .meta({ id: "ModuleSettings" });

export const savedModuleSettings = z.strictObject({ values: z.record(z.string(), z.unknown()), base });

export const moduleEnabledBody = z.object({ enabled: z.boolean() });
export const moduleSettingsBody = z.object({ settings: z.record(z.string(), z.unknown()), base: z.string().max(64) });

// Teams.

const teamFields = {
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  members: z.number().int().nonnegative(),
  managed: z.boolean().meta({ description: "True when the org's identity provider manages its members." }),
  base,
};

export const teamSchema = z.strictObject(teamFields).meta({ id: "DirectoryTeam" });

export const teamDetailSchema = z
  .strictObject({
    ...teamFields,
    people: z.array(z.strictObject({ id: z.uuid(), name: z.string(), email: z.string(), image: imageLink.nullable() })),
    roles: z.array(
      z.strictObject({
        assignmentId: z.uuid(),
        roleId: z.uuid(),
        name: z.string(),
        appId: z.uuid().nullable(),
        appName: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: "DirectoryTeamDetail" });

export const createTeamBody = z.object({ name, description });
export const updateTeamBody = z.object({ name: name.optional(), description, base });
export const teamMembersBody = z.object({ userIds: z.array(z.uuid()).min(1).max(100) });

// Orgs.

const retentionDays = z.literal([...AUDIT_RETENTION_DAYS]);

export const orgSettingsSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    logo: imageLink.nullable(),
    timezone: z.string().nullable(),
    locale: z.string().nullable(),
    accentColor: z.string().nullable().meta({ description: '"#rrggbb", when the console allows org colors.' }),
    auditRetentionDays: retentionDays.nullable().meta({ description: "Null keeps audit records forever." }),
    base,
  })
  .meta({ id: "OrgSettings" });

export const updateOrgBody = z.object({
  name: name.optional(),
  slug: slug.optional(),
  timezone: timezone.nullable().optional(),
  locale: locale.nullable().optional(),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .meta({ description: "Only where the console allows org colors." }),
  auditRetentionDays: retentionDays.nullable().optional(),
  base,
});

export const deletionBody = z.object({
  confirmName: z.string().meta({ description: "The org's name, typed exactly." }),
});
export const scheduledDeletion = z.strictObject({ restorableUntil: iso });
export const orgDeletionSchema = z
  .strictObject({ id: z.uuid(), name: z.string(), restorableUntil: iso })
  .meta({ id: "OrgDeletion" });
export const createOrgBody = z.object({ name, slug });
export const createdOrg = z.strictObject({ orgId: z.uuid() });

// The person's own settings.

export const profileSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    picture: imageLink.nullable(),
    timezone: z.string().nullable(),
    locale: z.string().nullable(),
  })
  .meta({ id: "Profile" });

export const updateProfileBody = z.object({
  name: name.optional(),
  timezone: timezone.nullable().optional(),
  locale: locale.nullable().optional(),
});

export const preferencesSchema = z
  .strictObject({
    theme: z.enum(["light", "dark", "system"]),
    density: z.enum(["compact", "comfortable"]),
    defaultOrgId: z.uuid().nullable(),
    defaultAppId: z.uuid().nullable(),
  })
  .meta({ id: "Preferences" });

export const updatePreferencesBody = preferencesSchema.partial().strip();

export const personalTokenSchema = z
  .strictObject({
    id: z.uuid(),
    orgId: z.uuid(),
    appId: z.uuid().nullable(),
    name: z.string(),
    prefix: z.string(),
    expiresAt: iso.nullable(),
    lastUsedAt: iso.nullable(),
    revokedAt: iso.nullable(),
    createdAt: iso,
  })
  .meta({ id: "PersonalToken" });

export const createTokenBody = z.object({
  name,
  appId: z.uuid().optional().meta({ description: "Limit the token to this App." }),
  expiresAt: iso.meta({ description: "Within a year." }),
});

export const createdToken = z
  .strictObject({
    token: z.string().meta({ description: "The full token. It's shown only in this response." }),
    row: personalTokenSchema.optional(),
  })
  .meta({ id: "CreatedPersonalToken" });

export const myAccessSchema = z
  .strictObject({
    orgs: z.array(named),
    teams: z.array(named),
    apps: z.array(named),
    assignments: z.array(
      z.strictObject({
        role: z.string(),
        appId: z.uuid().nullable(),
        appName: z.string().nullable(),
        via: z.string().meta({ description: '"direct", or "team <name>".' }),
      }),
    ),
    effective: z
      .strictObject({
        modules: z.array(
          z.strictObject({
            id: z.string(),
            label: z.string(),
            actions: z.array(
              z.strictObject({
                action: z.string(),
                label: z.string(),
                state: z.enum(["allowed", "some", "denied"]),
                limits: z.array(z.string()).optional(),
              }),
            ),
          }),
        ),
      })
      .optional()
      .meta({ description: "Only with ?app: the person's effective permissions in that App." }),
  })
  .meta({ id: "MyAccess" });

export const orgViewSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    logo: imageLink.nullable(),
    licensedModules: z.array(
      z.strictObject({
        moduleId: z.string(),
        label: z.string(),
        expiresAt: iso.nullable(),
        // Feature 009: the module's license stage, and when the next one starts.
        stage: z.enum(["active", "expiring", "grace", "read-only", "locked"]),
        nextStageAt: iso.nullable(),
      }),
    ),
    plan: z
      .enum(["pro", "enterprise"])
      .nullable()
      .meta({ description: "The highest edition among the org's license keys." }),
    requiresSso: z.boolean(),
    installation: z
      .strictObject({ orgMode: z.enum(["single", "multi"]) })
      .meta({ description: "Feature 013: a single-org installation never shows its org." }),
  })
  .meta({ id: "OrgView" });

// Switching and landing.

export const myOrgSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    logo: imageLink.nullable(),
    current: z.boolean(),
    scheduledForDeletion: z.boolean(),
  })
  .meta({ id: "MyOrg" });

export const myAppSchema = z
  .strictObject({ id: z.uuid(), name: z.string(), slug: z.string(), lastUsed: z.boolean() })
  .meta({ id: "MyApp" });

export const homeSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("app"), appId: z.uuid(), slug: z.string() }),
    z.strictObject({ kind: z.literal("org") }),
    z.strictObject({
      kind: z.literal("no-access"),
      admins: z.array(z.strictObject({ name: z.string(), image: imageLink.nullable() })),
    }),
  ])
  .meta({ id: "Home", description: "Where the person lands in the current org." });

export const imageQuery = z.object({
  exp: z.coerce.number().int().meta({ description: "When the link expires, in seconds since the epoch." }),
  sig: z.string(),
});
