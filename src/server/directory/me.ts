/**
 * The person's own settings (US7; FR-026, FR-026a; research R12): profile and picture, preferences, personal tokens
 * with rotation, their own access, and the current org's read-only view. Each acts only on the caller's own records,
 * which constitution Principle II v1.4.0 authorizes by identity, and treats anyone else's as not found.
 */
import "server-only";

import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments, roles } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teamMembers, teams } from "../../db/schema/teams";
import { type AdminContext, createPersonalToken, listPersonalTokens, revokePersonalToken } from "../auth/admin";
import { orgRequiresSso } from "../auth/credentials";
import type { RequestIdentity } from "../auth/identity";
import { createAccess } from "../authz/access";
import { type EffectivePermissions, ownEffectivePermissions } from "../authz/explain";
import { orgLicensing } from "../license/org-licensing";
import { actorOfIdentity, invalidMessage, notFound, parse, recordChange, userOf } from "./common";
import type { CorePlatformDirectory } from "./create-directory";
import { myApps } from "./home";
import { deleteImage, IMAGE_REF_PREFIX, pictureUrl, storeImage } from "./images";
import { type DirectoryInternals, directoryForAuth, directoryInternalsOf } from "./internals";
import { locale, timezone } from "./orgs";

export type Profile = {
  id: string;
  name: string;
  email: string;
  picture: string | null;
  timezone: string | null;
  locale: string | null;
};

const profileOf = (internals: DirectoryInternals, user: typeof users.$inferSelect): Profile => ({
  id: user.id,
  name: user.name,
  email: user.email,
  picture: pictureUrl(internals.environment.secret, internals.environment.baseURL, user.image),
  timezone: user.timezone,
  locale: user.locale,
});

async function me(internals: DirectoryInternals, identity: RequestIdentity, lock = false) {
  const person = userOf(identity);
  const query = internals.db
    .select()
    .from(users)
    .where(and(eq(users.id, person.id), isNull(users.removedAt)));
  const [user] = lock ? await query.for("update") : await query;
  if (!user) throw notFound();
  return user;
}

export async function getProfile(identity: RequestIdentity, directory: CorePlatformDirectory): Promise<Profile> {
  const internals = directoryInternalsOf(directory);
  return profileOf(internals, await me(internals, identity));
}

const profileInput = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(200).optional(),
  timezone: timezone.nullable().optional(),
  locale: locale.nullable().optional(),
});

export async function updateProfile(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: z.input<typeof profileInput>,
) {
  const data = parse(profileInput, input);
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const [user] = await internals.db.transaction(async (tx) => {
    const updated = await tx
      .update(users)
      .set({
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
        ...(data.locale !== undefined ? { locale: data.locale } : {}),
      })
      .where(and(eq(users.id, person.id), isNull(users.removedAt)))
      .returning();
    await recordChange(tx as never, {
      action: "platform:profile:updated",
      orgId: null,
      actor: actorOfIdentity(identity),
      resourceType: "platform::User",
      resourceId: person.id,
      details: { fields: Object.keys(data) },
    });
    return updated;
  });
  if (!user) throw notFound();
  return profileOf(internals, user);
}

/** Uploads or clears the person's picture; an uploaded one they replace is deleted (research R13). */
export async function setProfilePicture(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { image: Uint8Array | null },
) {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const user = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const [current] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, person.id), isNull(users.removedAt)))
      .for("update");
    if (!current) throw notFound();
    let image: string | null = null;
    if (input.image) {
      const stored = await storeImage(db, { kind: "avatar", userId: person.id, bytes: input.image });
      if (!stored) throw invalidMessage("Upload a PNG, JPEG or WebP image of at most 512 KB.");
      image = `${IMAGE_REF_PREFIX}${stored.id}`;
    }
    const [updated] = await db.update(users).set({ image }).where(eq(users.id, person.id)).returning();
    if (current.image?.startsWith(IMAGE_REF_PREFIX))
      await deleteImage(db, current.image.slice(IMAGE_REF_PREFIX.length));
    await recordChange(db, {
      action: "platform:profile:updated",
      orgId: null,
      actor: actorOfIdentity(identity),
      resourceType: "platform::User",
      resourceId: person.id,
      details: { picture: image ? "set" : "removed" },
    });
    return updated ?? current;
  });
  return profileOf(internals, user);
}

export type Preferences = {
  theme: "light" | "dark" | "system";
  density: "compact" | "comfortable";
  defaultOrgId: string | null;
  defaultAppId: string | null;
};

const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  density: "compact",
  defaultOrgId: null,
  defaultAppId: null,
};
const preferencesInput = z
  .object({
    theme: z.enum(["light", "dark", "system"]),
    density: z.enum(["compact", "comfortable"]),
    defaultOrgId: z.uuid().nullable(),
    defaultAppId: z.uuid().nullable(),
  })
  .partial();

/** The fields that are set, so a missing one keeps the value it's spread over. */
const setFields = (values: z.output<typeof preferencesInput>): Partial<Preferences> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const preferencesOf = (stored: Record<string, unknown>): Preferences => {
  const parsed = preferencesInput.safeParse(stored);
  return { ...DEFAULT_PREFERENCES, ...(parsed.success ? setFields(parsed.data) : {}) };
};

export async function getPreferences(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
): Promise<Preferences> {
  const internals = directoryInternalsOf(directory);
  return preferencesOf((await me(internals, identity)).preferences);
}

/** Kept on the account, so they follow the person across devices (FR-026). */
export async function updatePreferences(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: z.input<typeof preferencesInput>,
): Promise<Preferences> {
  const data = parse(preferencesInput, input);
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  if (data.defaultOrgId) {
    const [member] = await internals.db
      .select({ id: orgMembers.id })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, data.defaultOrgId), eq(orgMembers.userId, person.id), eq(orgMembers.status, "active")),
      );
    if (!member) throw notFound();
  }
  return internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const [current] = await db.select().from(users).where(eq(users.id, person.id)).for("update");
    if (!current) throw notFound();
    const next: Preferences = { ...preferencesOf(current.preferences), ...setFields(data) };
    await db.update(users).set({ preferences: next }).where(eq(users.id, person.id));
    await recordChange(db, {
      action: "platform:preferences:updated",
      orgId: null,
      actor: actorOfIdentity(identity),
      resourceType: "platform::User",
      resourceId: person.id,
      details: { fields: Object.keys(data) },
    });
    return next;
  });
}

const tokenContext = (internals: DirectoryInternals, db?: CorePlatformDatabase): AdminContext => ({
  db: db ?? internals.db,
  baseURL: internals.environment.baseURL,
  source: "auth",
});

export type PersonalTokenRow = Awaited<ReturnType<typeof listPersonalTokens>>[number];

export async function listMyTokens(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
): Promise<PersonalTokenRow[]> {
  const internals = directoryInternalsOf(directory);
  return listPersonalTokens(tokenContext(internals), { userId: userOf(identity).id });
}

const tokenInput = z.object({
  name: z.string().trim().min(1, "Name the token.").max(200),
  appId: z.uuid().optional(),
  expiresAt: z.coerce.date(),
});

/** A personal token for the current org, with feature 003's rules (expiry within a year, SSO). Shown once. */
export async function createMyToken(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: z.input<typeof tokenInput>,
) {
  const data = parse(tokenInput, input);
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  if (!identity.orgId) throw notFound();
  const { id, token } = await createPersonalToken(tokenContext(internals), {
    userId: person.id,
    orgId: identity.orgId,
    ...(data.appId ? { appId: data.appId } : {}),
    name: data.name,
    expiresAt: data.expiresAt,
    viaSsoSession: Boolean(identity.ssoProviderId),
  });
  const row = (await listMyTokens(identity, directory)).find((candidate) => candidate.id === id);
  return { token, row };
}

/** Replaces a token with a new one of the same name, App and expiry, and revokes the old one, together (FR-026). */
export async function rotateMyToken(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { id: string },
) {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const current = (await listMyTokens(identity, directory)).find(
    (candidate) => candidate.id === input.id && !candidate.revokedAt,
  );
  if (!current?.expiresAt) throw notFound();
  if (current.expiresAt <= new Date()) throw invalidMessage("This token has expired. Create a new one instead.");
  const created = await internals.db.transaction(async (tx) => {
    const context = tokenContext(internals, tx as unknown as CorePlatformDatabase);
    const next = await createPersonalToken(context, {
      userId: person.id,
      orgId: current.orgId,
      ...(current.appId ? { appId: current.appId } : {}),
      name: current.name,
      expiresAt: current.expiresAt as Date,
      viaSsoSession: Boolean(identity.ssoProviderId),
    });
    await revokePersonalToken(context, { id: current.id, userId: person.id });
    await recordChange(tx as never, {
      action: "platform:auth:personal-token-rotated",
      orgId: current.orgId,
      appId: current.appId,
      actor: actorOfIdentity(identity),
      resourceType: "PersonalToken",
      resourceId: next.id,
      details: { replaced: current.id },
    });
    return next;
  });
  const row = (await listMyTokens(identity, directory)).find((candidate) => candidate.id === created.id);
  return { token: created.token, row };
}

export async function revokeMyToken(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { id: string },
): Promise<void> {
  const internals = directoryInternalsOf(directory);
  await revokePersonalToken(tokenContext(internals), { id: input.id, userId: userOf(identity).id });
}

export type MyAccess = {
  orgs: { id: string; name: string }[];
  teams: { id: string; name: string }[];
  apps: { id: string; name: string }[];
  assignments: { role: string; appId: string | null; appName: string | null; via: string }[];
  effective?: EffectivePermissions;
};

/** The person's orgs, and in the current org their teams, Apps, roles and effective permissions, read-only. */
export async function myAccess(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { appId?: string | undefined } = {},
): Promise<MyAccess> {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const memberships = await internals.db
    .select({ id: orgs.id, name: orgs.name })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, person.id), eq(orgMembers.status, "active"), isNull(orgs.removedAt)))
    .orderBy(orgs.name);
  if (!identity.orgId) return { orgs: memberships, teams: [], apps: [], assignments: [] };
  const orgId = identity.orgId;
  const mine = await internals.db
    .select({ id: teams.id, name: teams.name })
    .from(teamMembers)
    .innerJoin(teams, and(eq(teams.id, teamMembers.teamId), isNull(teams.removedAt)))
    .where(and(eq(teamMembers.orgId, orgId), eq(teamMembers.userId, person.id)))
    .orderBy(teams.name);
  const teamNames = new Map(mine.map((team) => [team.id, team.name]));
  const held = await internals.db
    .select({
      role: roles.name,
      appId: roleAssignments.appId,
      appName: apps.name,
      userId: roleAssignments.userId,
      teamId: roleAssignments.teamId,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .leftJoin(apps, eq(apps.id, roleAssignments.appId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        or(
          eq(roleAssignments.userId, person.id),
          ...(mine.length > 0 ? mine.map((team) => eq(roleAssignments.teamId, team.id)) : []),
        ),
        or(isNull(roleAssignments.appId), isNull(apps.removedAt)),
      ),
    )
    .orderBy(roles.name);
  const access = createAccess(internals.authz, identity, {});
  const reachable = await myApps(access);
  if (input.appId && !reachable.some((app) => app.id === input.appId)) throw notFound();
  return {
    orgs: memberships,
    teams: mine,
    apps: reachable.map((app) => ({ id: app.id, name: app.name })),
    assignments: held.map((row) => ({
      role: row.role,
      appId: row.appId,
      appName: row.appName,
      via: row.teamId ? `team ${teamNames.get(row.teamId) ?? ""}`.trim() : "direct",
    })),
    ...(input.appId ? { effective: await ownEffectivePermissions(access, { appId: input.appId }) } : {}),
  };
}

export type OrgView = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  /**
   * Every paid module the org has, in any stage (feature 009). `expiresAt` is the end date, kept from feature 005.
   * Seat holders are never included (FR-037).
   */
  licensedModules: {
    moduleId: string;
    label: string;
    expiresAt: string | null;
    stage: "active" | "expiring" | "grace" | "read-only" | "locked";
    nextStageAt: string | null;
  }[];
  /** Feature 009: the highest edition among the org's license keys, or null. */
  plan: "pro" | "enterprise" | null;
  requiresSso: boolean;
  /** Feature 013: whether this is a single-org or a multi-org installation. */
  installation: { orgMode: "single" | "multi" };
};

/** The current org's settings that affect every member, read-only (FR-026). */
export async function orgView(identity: RequestIdentity, directory: CorePlatformDirectory): Promise<OrgView> {
  const internals = directoryInternalsOf(directory);
  if (!identity.orgId) throw notFound();
  const [org] = await internals.db
    .select()
    .from(orgs)
    .where(and(eq(orgs.id, identity.orgId), isNull(orgs.removedAt)));
  if (!org) throw notFound();
  // Feature 009: from the org's key, the installation key and its grants (research R13).
  const licensing = await orgLicensing(internals.db, org.id);
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    logo: org.logoImageId
      ? pictureUrl(internals.environment.secret, internals.environment.baseURL, `${IMAGE_REF_PREFIX}${org.logoImageId}`)
      : null,
    licensedModules: [...licensing.modules.values()].map((module) => ({
      moduleId: module.moduleId,
      label: internals.modules.get(module.moduleId)?.label ?? module.moduleId,
      expiresAt: module.endsAt?.toISOString() ?? null,
      stage: module.stage as OrgView["licensedModules"][number]["stage"],
      nextStageAt: module.nextStageAt?.toISOString() ?? null,
    })),
    plan: licensing.plan,
    requiresSso: await orgRequiresSso(internals.db, org.id),
    installation: { orgMode: internals.orgMode },
  };
}

/** For server pages: the picture to show for a stored users.image value (research R13). */
export function imageUrlFor(directory: CorePlatformDirectory, image: string | null): string | null {
  const internals = directoryInternalsOf(directory);
  return pictureUrl(internals.environment.secret, internals.environment.baseURL, image);
}
