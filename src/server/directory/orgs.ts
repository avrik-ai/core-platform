/**
 * Org settings and the org's lifecycle (US6; FR-021, FR-022, FR-022a to FR-022c; research R8, R16): details and logo,
 * scheduled deletion with a 30-day undo, finalizing, and creating orgs from the console and the CLI.
 *
 * A scheduled deletion sets removed_at, so every existing check that an org is live refuses it at once, plus
 * restorable_until. Finalizing clears restorable_until and keeps removed_at: the org stays removed, its address is
 * free, and only an operator can restore it.
 */
import { reservedOrgSlugs } from "../console/routes";
import "server-only";

import { and, count, eq, gt, gte, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments } from "../../db/schema/access";
import { SLUG_PATTERN } from "../../db/schema/columns";
import { AUDIT_RETENTION_DAYS } from "../../db/schema/constants";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teamMembers, teams } from "../../db/schema/teams";
import { CorePlatformAdminError } from "../auth/admin";
import type { RequestIdentity } from "../auth/identity";
import { switchOrg } from "../auth/orgs";
import { type Access, ensureReady } from "../authz/access";
import { type AdminActor, actorFor, assignRoleAs, requireAllowed } from "../authz/admin";
import type { AuditActor } from "../authz/audit";
import { ORG_OWNER_ROLE } from "../authz/grants";
import type { AuthzInternals } from "../authz/internals";
import { describeError } from "../shared/log-error";
import { accentProblem } from "./accent";
import {
  actorOfIdentity,
  directoryOfAccess,
  invalidMessage,
  limit,
  notFound,
  orgOfAccess,
  parse,
  recordChange,
  refuseReservedSlug,
  stale,
  taken,
  userOf,
} from "./common";
import type { CorePlatformDirectory } from "./create-directory";
import { deletionScheduledEmail, orgEmailBrand } from "./emails";
import { deleteImage, IMAGE_REF_PREFIX, pictureUrl, storeImage } from "./images";
import { type DirectoryInternals, directoryForAuth, directoryInternalsOf } from "./internals";

export const RESTORE_DAYS = 30;
export const ORGS_PER_DAY = 5;

const SLUG_LOCK = "core_platform:org-slugs";
const lockSlugs = (db: CorePlatformDatabase) => db.execute(sql`select pg_advisory_xact_lock(hashtext(${SLUG_LOCK}))`);

const timeZones = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);
export const timezone = z
  .string()
  .trim()
  .max(64)
  .refine((value) => timeZones.has(value) || value === "UTC", "Choose a time zone from the list.");
export const locale = z
  .string()
  .trim()
  .max(35)
  .refine((value) => {
    try {
      return Intl.getCanonicalLocales(value).length === 1;
    } catch {
      return false;
    }
  }, "Choose a language from the list.");
const name = z.string().trim().min(1, "Enter a name.").max(200);
const slug = z
  .string()
  .trim()
  .regex(
    new RegExp(SLUG_PATTERN),
    "Use 2 to 63 lowercase letters, digits and hyphens, starting with a letter or digit.",
  );

export type OrgSettings = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  timezone: string | null;
  locale: string | null;
  /** Feature 007: the org's accent color, "#rrggbb", when the console allows org customization. */
  accentColor: string | null;
  /** Feature 008: how long the org's audit records are kept, in days; null keeps them forever (FR-022). */
  auditRetentionDays: AuditRetentionDays | null;
  base: string;
};

export type AuditRetentionDays = (typeof AUDIT_RETENTION_DAYS)[number];

const settingsOf = (internals: DirectoryInternals, org: typeof orgs.$inferSelect): OrgSettings => ({
  id: org.id,
  name: org.name,
  slug: org.slug,
  logo: org.logoImageId
    ? pictureUrl(internals.environment.secret, internals.environment.baseURL, `${IMAGE_REF_PREFIX}${org.logoImageId}`)
    : null,
  timezone: org.timezone,
  locale: org.locale,
  accentColor: org.accentColor,
  auditRetentionDays: org.auditRetentionDays as AuditRetentionDays | null,
  base: org.updatedAt.toISOString(),
});

async function liveOrg(db: CorePlatformDatabase, orgId: string, lock = false) {
  const query = db
    .select()
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

/** Finalizes deletions whose 30 days have passed, recording each once (FR-022c). Returns how many. */
export async function finalizeDeletions(db: CorePlatformDatabase, input: { slug?: string; orgId?: string } = {}) {
  const finalized = await db
    .update(orgs)
    .set({ restorableUntil: null })
    .where(
      and(
        isNotNull(orgs.restorableUntil),
        lte(orgs.restorableUntil, new Date()),
        input.slug ? eq(orgs.slug, input.slug) : undefined,
        input.orgId ? eq(orgs.id, input.orgId) : undefined,
      ),
    )
    .returning({ id: orgs.id, name: orgs.name });
  for (const org of finalized) {
    await recordChange(db, {
      action: "platform:org:deletion-finalized",
      orgId: org.id,
      actor: { type: "system", label: "core-platform" },
      resourceType: "platform::Org",
      resourceId: org.id,
      details: { name: org.name },
    });
  }
  return finalized.length;
}

/** Whether another org holds this address: a live one, or one whose deletion can still be cancelled (research R8). */
async function slugTaken(db: CorePlatformDatabase, value: string, except?: string): Promise<boolean> {
  await finalizeDeletions(db, { slug: value });
  const [row] = await db
    .select({ n: count() })
    .from(orgs)
    .where(
      and(
        eq(orgs.slug, value),
        except ? sql`${orgs.id} <> ${except}` : undefined,
        or(isNull(orgs.removedAt), gt(orgs.restorableUntil, new Date())),
      ),
    );
  return (row?.n ?? 0) > 0;
}

/** The console's own top-level addresses, which no org slug may take (feature 007, research R4). */
const RESERVED_BY_THE_CONSOLE: ReadonlySet<string> = new Set(reservedOrgSlugs());

const takenSlug = (value: string) => taken("slug", `Another organization already uses the address ${value}.`);

export async function getOrgSettings(access: Access): Promise<OrgSettings> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:settings:manage");
  const org = await liveOrg(internals.db, orgId);
  if (!org) throw notFound();
  return settingsOf(internals, org);
}

const updateInput = z.object({
  name: name.optional(),
  slug: slug.optional(),
  timezone: timezone.nullable().optional(),
  locale: locale.nullable().optional(),
  /** Feature 007: only where the console's brand allows org customization. */
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Write the color as #rrggbb.")
    .transform((value) => value.toLowerCase())
    .nullable()
    .optional(),
  /** Feature 008: 1, 2, 3 or 7 years, or null for forever (FR-022). */
  auditRetentionDays: z
    .number()
    .int()
    .refine(
      (value) => (AUDIT_RETENTION_DAYS as readonly number[]).includes(value),
      "Choose 1, 2, 3 or 7 years, or forever.",
    )
    .nullable()
    .optional(),
  base: z.string(),
});

/** Refuses an accent the console doesn't allow, or that fails contrast. Clearing it (null) is always allowed. */
function refuseAccent(internals: DirectoryInternals, accent: string | null | undefined) {
  if (accent === undefined || accent === null) return;
  if (!internals.orgCustomization) throw accentInvalid("This console doesn't allow org colors.");
  const problem = accentProblem(accent, internals.orgCustomization.backgrounds);
  if (problem) throw accentInvalid(problem);
}

const accentInvalid = (message: string) =>
  new CorePlatformAdminError("invalid", `accentColor: ${message}`, {
    problems: [message],
    fields: [{ path: "accentColor", message }],
  });

export async function updateOrgSettings(access: Access, input: z.input<typeof updateInput>): Promise<OrgSettings> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:settings:manage");
  const data = parse(updateInput, input);
  refuseReservedSlug(internals, "org", data.slug);
  refuseAccent(internals, data.accentColor);
  const org = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    if (data.slug !== undefined) await lockSlugs(db);
    const row = await liveOrg(db, orgId, true);
    if (!row) throw notFound();
    if (row.updatedAt.toISOString() !== data.base) throw stale();
    if (data.slug !== undefined && data.slug !== row.slug && (await slugTaken(db, data.slug, orgId))) {
      throw takenSlug(data.slug);
    }
    const changes = {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.slug !== undefined ? { slug: data.slug } : {}),
      ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
      ...(data.locale !== undefined ? { locale: data.locale } : {}),
      ...(data.accentColor !== undefined ? { accentColor: data.accentColor } : {}),
      ...(data.auditRetentionDays !== undefined ? { auditRetentionDays: data.auditRetentionDays } : {}),
    };
    const [updated] = await db.update(orgs).set(changes).where(eq(orgs.id, orgId)).returning();
    if (!updated) throw stale();
    await recordChange(db, {
      action: "platform:org:updated",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Org",
      resourceId: orgId,
      details: {
        before: {
          name: row.name,
          slug: row.slug,
          timezone: row.timezone,
          locale: row.locale,
          ...(data.accentColor !== undefined ? { accentColor: row.accentColor } : {}),
          ...(data.auditRetentionDays !== undefined ? { auditRetentionDays: row.auditRetentionDays } : {}),
        },
        after: changes,
      },
    });
    return updated;
  });
  return settingsOf(internals, org);
}

/** Sets or clears the org's logo; the previous image is deleted (research R13). */
export async function setOrgLogo(
  access: Access,
  input: { image: Uint8Array | null; base: string },
): Promise<OrgSettings> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:settings:manage");
  const org = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const row = await liveOrg(db, orgId, true);
    if (!row) throw notFound();
    if (row.updatedAt.toISOString() !== input.base) throw stale();
    let logoImageId: string | null = null;
    if (input.image) {
      const stored = await storeImage(db, { kind: "org_logo", orgId, bytes: input.image });
      if (!stored) throw invalidMessage("Upload a PNG, JPEG or WebP image of at most 512 KB.");
      logoImageId = stored.id;
    }
    const [updated] = await db.update(orgs).set({ logoImageId }).where(eq(orgs.id, orgId)).returning();
    await deleteImage(db, row.logoImageId);
    await recordChange(db, {
      action: "platform:org:updated",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Org",
      resourceId: orgId,
      details: { logo: logoImageId ? "set" : "removed" },
    });
    return updated ?? row;
  });
  return settingsOf(internals, org);
}

/** Members holding Org Owner for the whole org, directly or through a team, for the deletion emails. */
/** The org's active Org Owners, directly or through teams. Internal: for emails and the license screens (feature 009). */
export async function orgOwners(db: CorePlatformDatabase, orgId: string) {
  return db
    .selectDistinct({ id: users.id, email: users.email, name: users.name })
    .from(roleAssignments)
    .leftJoin(teamMembers, eq(teamMembers.teamId, roleAssignments.teamId))
    .innerJoin(users, or(eq(users.id, roleAssignments.userId), eq(users.id, teamMembers.userId)))
    .innerJoin(
      orgMembers,
      and(eq(orgMembers.userId, users.id), eq(orgMembers.orgId, orgId), eq(orgMembers.status, "active")),
    )
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.roleId, ORG_OWNER_ROLE()),
        isNull(roleAssignments.appId),
      ),
    );
}

/** Schedules the org's deletion: members lose access at once; Org Owners can cancel for 30 days (FR-022, FR-022c). */
export async function scheduleOrgDeletion(access: Access, input: { confirmName: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:org:delete");
  // Feature 013 (FR-009): a single-org installation's one org is removed by its operator, not from the console.
  if (internals.orgMode === "single") throw notFound();
  const person = userOf(access.identity);
  const restorableUntil = new Date(Date.now() + RESTORE_DAYS * 86_400_000);
  const org = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const row = await liveOrg(db, orgId, true);
    if (!row) throw notFound();
    if (input.confirmName.trim() !== row.name)
      throw invalidMessage("Type the organization's name exactly to delete it.");
    await db
      .update(orgs)
      .set({ removedAt: new Date(), restorableUntil, removedBy: person.id })
      .where(eq(orgs.id, orgId));
    await recordChange(db, {
      action: "platform:org:deletion-scheduled",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Org",
      resourceId: orgId,
      details: { restorableUntil: restorableUntil.toISOString() },
    });
    return row;
  });
  const url = new URL(`/orgs/${orgId}/deletion`, internals.environment.baseURL).toString();
  for (const owner of await orgOwners(internals.db, orgId)) {
    try {
      await internals.environment.mailer.send(
        deletionScheduledEmail(
          orgEmailBrand(internals.environment.brand, internals.orgCustomization, org.accentColor),
          {
            to: owner.email,
            url,
            orgName: org.name,
            scheduledBy: person.name || person.email,
            restorableUntil,
          },
        ),
      );
    } catch (error) {
      console.error("[core-platform] deletion email failed", describeError(error));
    }
  }
  return { restorableUntil: restorableUntil.toISOString() };
}

/**
 * Whether this person holds Org Owner for the whole org, directly or through a team, whatever the org's state. As for
 * access itself, only an active member counts, and a team only while it exists: suspension keeps a person's roles and
 * removing a team keeps its assignments, and neither may decide for the org.
 */
export async function holdsOwner(db: CorePlatformDatabase, orgId: string, userId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(roleAssignments)
    .innerJoin(
      orgMembers,
      and(eq(orgMembers.orgId, roleAssignments.orgId), eq(orgMembers.userId, userId), eq(orgMembers.status, "active")),
    )
    .leftJoin(teamMembers, and(eq(teamMembers.teamId, roleAssignments.teamId), eq(teamMembers.userId, userId)))
    .leftJoin(teams, and(eq(teams.id, teamMembers.teamId), isNull(teams.removedAt)))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.roleId, ORG_OWNER_ROLE()),
        isNull(roleAssignments.appId),
        or(eq(roleAssignments.userId, userId), isNotNull(teams.id)),
      ),
    );
  return (row?.n ?? 0) > 0;
}

/** A scheduled deletion, as its Org Owners see it. */
export async function orgDeletion(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { orgId: string },
) {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  if (!z.uuid().safeParse(input.orgId).success) throw notFound();
  const [org] = await internals.db.select().from(orgs).where(eq(orgs.id, input.orgId));
  if (!org?.restorableUntil || !(await holdsOwner(internals.db, org.id, person.id))) throw notFound();
  return { id: org.id, name: org.name, restorableUntil: org.restorableUntil.toISOString() };
}

/**
 * Cancels a scheduled deletion (FR-022c; constitution Principle II v1.4.0: someone who held Org Owner when it was
 * scheduled, and still does). Past the 30 days, it's final and only an operator can restore the org.
 */
export async function cancelOrgDeletion(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: { orgId: string },
): Promise<void> {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  if (!z.uuid().safeParse(input.orgId).success) throw notFound();
  const [found] = await internals.db.select().from(orgs).where(eq(orgs.id, input.orgId));
  if (!found?.removedAt || !(await holdsOwner(internals.db, found.id, person.id))) throw notFound();
  // Past the deadline: recorded as final first, in its own transaction, so the refusal below doesn't undo it.
  await finalizeDeletions(internals.db, { orgId: found.id });
  const final = () =>
    invalidMessage("This organization's deletion is final. Ask your installation's operator to restore it.");
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockSlugs(db);
    const [org] = await db.select().from(orgs).where(eq(orgs.id, input.orgId)).for("update");
    if (!org?.removedAt) throw notFound();
    if (!org.restorableUntil || org.restorableUntil <= new Date()) throw final();
    await db.update(orgs).set({ removedAt: null, restorableUntil: null, removedBy: null }).where(eq(orgs.id, org.id));
    await recordChange(db, {
      action: "platform:org:deletion-cancelled",
      orgId: org.id,
      actor: actorOfIdentity(identity),
      resourceType: "platform::Org",
      resourceId: org.id,
    });
  });
}

const createInput = z.object({ name, slug });

/** Inserts an org with its first Org Owner, in the caller's transaction (FR-022a, FR-022b). */
export async function insertOrg(
  db: CorePlatformDatabase,
  authz: AuthzInternals,
  input: {
    name: string;
    slug: string;
    ownerId: string | null;
    createdBy: string | null;
    actor: AuditActor;
    source: "console" | "cli";
  },
): Promise<string> {
  // Feature 013 (FR-016): the operator command can't take a console address either; a product's own reservedPaths
  // aren't known here, so createOrg and org settings still check those.
  if (RESERVED_BY_THE_CONSOLE.has(input.slug)) {
    const message = `The address ${input.slug} is reserved by the console. Choose another.`;
    throw new CorePlatformAdminError("invalid", `slug: ${message}`, {
      problems: [message],
      fields: [{ path: "slug", message }],
    });
  }
  await lockSlugs(db);
  if (await slugTaken(db, input.slug)) throw takenSlug(input.slug);
  const [org] = await db
    .insert(orgs)
    .values({ name: input.name, slug: input.slug, createdBy: input.createdBy })
    .returning({ id: orgs.id });
  if (!org) throw new Error("The org wasn't stored");
  await recordChange(db, {
    action: "platform:org:created",
    orgId: org.id,
    actor: input.actor,
    source: input.source,
    resourceType: "platform::Org",
    resourceId: org.id,
    details: { name: input.name, slug: input.slug },
  });
  if (input.ownerId) {
    await db.insert(orgMembers).values({ orgId: org.id, userId: input.ownerId, status: "active" });
    const operator: AdminActor = { kind: "operator", internals: authz, orgId: org.id };
    await assignRoleAs(
      operator,
      { roleId: ORG_OWNER_ROLE(), principal: { type: "user", id: input.ownerId }, appId: null },
      { tx: db, auditAs: { actor: input.actor, source: input.source }, details: { reason: "org-creator" } },
    );
  }
  return org.id;
}

/** Creates an org from the console, when the installation allows it (FR-022a): the creator becomes its Org Owner. */
export async function createOrg(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  input: z.input<typeof createInput>,
): Promise<{ orgId: string }> {
  const internals = directoryInternalsOf(directory);
  if (!internals.allowOrgCreation) throw notFound();
  const data = parse(createInput, input);
  refuseReservedSlug(internals, "org", data.slug);
  const person = userOf(identity);
  await ensureReady(internals.authz);
  const orgId = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockSlugs(db);
    const [recent] = await db
      .select({ n: count() })
      .from(orgs)
      .where(and(eq(orgs.createdBy, person.id), gte(orgs.createdAt, new Date(Date.now() - 86_400_000))));
    if ((recent?.n ?? 0) >= ORGS_PER_DAY) throw limit(`You can create at most ${ORGS_PER_DAY} organizations a day.`);
    return insertOrg(db, internals.authz, {
      name: data.name,
      slug: data.slug,
      ownerId: person.id,
      createdBy: person.id,
      actor: actorOfIdentity(identity),
      source: "console",
    });
  });
  if (identity.sessionId) await switchOrg(internals.auth, identity.sessionId, orgId);
  return { orgId };
}

export const orgCreationAllowed = (directory: CorePlatformDirectory) =>
  directoryInternalsOf(directory).allowOrgCreation;
