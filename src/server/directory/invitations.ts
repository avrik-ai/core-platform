/**
 * Invitations (US1, US2; research R4 to R6): hashed single-use links that expire after 7 days, re-checked when they're
 * accepted against what the inviter may grant at that moment. Invitations from an App's Members tab give roles only in
 * the Apps the inviter may assign roles in (FR-001a).
 */
import "server-only";

import { and, count, eq, gt, gte, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { roles } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { type InvitationRole, invitations, type SkippedInvitationRole } from "../../db/schema/directory";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { CorePlatformAdminError } from "../auth/admin";
import { orgRequiresSso } from "../auth/credentials";
import type { RequestIdentity } from "../auth/identity";
import { internalsOf } from "../auth/internals";
import { switchOrg } from "../auth/orgs";
import { type Access, createAccess, ensureReady } from "../authz/access";
import {
  type AdminActor,
  actorFor,
  assignRoleAs,
  checkExemptRoles,
  checkGrants,
  freshBundle,
  requireAllowed,
  rulesOfRole,
} from "../authz/admin";
import type { ResourceRef } from "../authz/declarations";
import { lockOrg } from "../authz/grants";
import { describeError } from "../shared/log-error";
import {
  actorOfIdentity,
  directoryOfAccess,
  invalidMessage,
  limit,
  notFound,
  orgOfAccess,
  parse,
  recordChange,
  userOf,
} from "./common";
import type { CorePlatformDirectory } from "./create-directory";
import { invitationEmail, orgEmailBrand } from "./emails";
import { type DirectoryInternals, directoryInternalsOf } from "./internals";
import { createHash, randomBytes } from "node:crypto";

export const INVITATION_DAYS = 7;
export const INVITE_BATCH_LIMIT = 50;
export const INVITES_PER_HOUR = 100;
export const PENDING_LIMIT = 1000;

const email = z
  .string()
  .trim()
  .max(320)
  .pipe(z.email({ message: "Enter a valid email address." }));
const roleEntry = z.object({ roleId: z.uuid(), appId: z.uuid().nullable() });
const inviteInput = z.object({
  emails: z
    .array(email)
    .min(1, "Enter at least one email address.")
    .max(INVITE_BATCH_LIMIT, `Invite at most ${INVITE_BATCH_LIMIT} addresses at once.`),
  roles: z.array(roleEntry).max(20, "An invitation can give at most 20 roles.").default([]),
  message: z.string().trim().max(1000).optional(),
  appId: z.uuid().optional(),
});

export type InviteResult = {
  email: string;
  outcome: "invited" | "replaced" | "added-to-app" | "already-member" | "reactivate-first";
  invitationId?: string;
  emailFailed?: boolean;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const keyOf = (value: string) => value.trim().toLowerCase();

/** Unfinished: not accepted, revoked or replaced. Pending also means not expired. */
const unfinished = () =>
  and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), isNull(invitations.replacedAt));

function linkFor(internals: DirectoryInternals, token: string): string {
  return new URL(`${internals.invitationPath}/${encodeURIComponent(token)}`, internals.environment.baseURL).toString();
}

type RoleRow = typeof roles.$inferSelect;

async function roleFor(db: CorePlatformDatabase, orgId: string, roleId: string): Promise<RoleRow | null> {
  const [row] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.id, roleId), or(eq(roles.orgId, orgId), isNull(roles.orgId))));
  return row ?? null;
}

async function liveApp(db: CorePlatformDatabase, orgId: string, appId: string) {
  const [row] = await db
    .select({ id: apps.id, name: apps.name })
    .from(apps)
    .where(and(eq(apps.id, appId), eq(apps.orgId, orgId), isNull(apps.removedAt)));
  return row ?? null;
}

/**
 * The roles an invitation may carry are limited exactly as direct assignments (FR-002): the role and App exist, the
 * role's scope fits, the inviter may assign roles there, and the roles are within what the inviter holds.
 */
async function checkInvitationRoles(
  actor: AdminActor,
  db: CorePlatformDatabase,
  orgId: string,
  entries: InvitationRole[],
) {
  const grants: { rules: Awaited<ReturnType<typeof rulesOfRole>>; scope: string | null }[] = [];
  const missing: { action: string; scope: string }[] = [];
  for (const entry of entries) {
    const role = await roleFor(db, orgId, entry.roleId);
    if (!role) throw notFound();
    const app = entry.appId ? await liveApp(db, orgId, entry.appId) : null;
    if (entry.appId && !app) throw notFound();
    if (role.scope === "org" && entry.appId) throw invalidMessage(`${role.name} can only be given for the whole org.`);
    if (role.scope === "app_only" && !entry.appId) throw invalidMessage(`${role.name} can only be given for one App.`);
    if (actor.kind === "access") {
      const at: ResourceRef = entry.appId ? { type: "platform::App", id: entry.appId } : { type: "platform::Org" };
      if (!(await actor.access.check("platform:role:assign", at))) {
        missing.push({ action: "platform:role:assign", scope: app ? app.name : "the whole org" });
      }
    }
    grants.push({ rules: await rulesOfRole(db, role.id), scope: entry.appId });
  }
  if (missing.length > 0) {
    throw new CorePlatformAdminError(
      "escalation",
      `You can't give roles where you can't assign them: ${missing.map((m) => m.scope).join(", ")}.`,
      { missing },
    );
  }
  await checkGrants(actor, db, await freshBundle(actor.internals, db, orgId), grants);
  await checkExemptRoles(
    actor,
    db,
    orgId,
    entries.map((entry) => entry.roleId),
  );
}

async function checkLimits(db: CorePlatformDatabase, orgId: string, inviterId: string | null, adding: number) {
  const [pending] = await db
    .select({ n: count() })
    .from(invitations)
    .where(and(eq(invitations.orgId, orgId), unfinished(), gt(invitations.expiresAt, sql`now()`)));
  if ((pending?.n ?? 0) + adding > PENDING_LIMIT) {
    throw limit(`An org can have at most ${PENDING_LIMIT} pending invitations. Revoke some first.`);
  }
  if (!inviterId) return;
  const [recent] = await db
    .select({ n: count() })
    .from(invitations)
    .where(and(eq(invitations.invitedBy, inviterId), gte(invitations.createdAt, sql`now() - interval '1 hour'`)));
  if ((recent?.n ?? 0) + adding > INVITES_PER_HOUR) {
    throw limit(`You can send at most ${INVITES_PER_HOUR} invitations an hour. Try again later.`);
  }
}

type Created = { id: string; email: string; token: string; expiresAt: Date };

async function sendEmails(
  internals: DirectoryInternals,
  orgId: string,
  created: Created[],
  inviter: { name: string | null; message: string | null },
) {
  const [org] = await internals.db
    .select({ name: orgs.name, accentColor: orgs.accentColor })
    .from(orgs)
    .where(eq(orgs.id, orgId));
  const brand = orgEmailBrand(internals.environment.brand, internals.orgCustomization, org?.accentColor);
  const failed = new Set<string>();
  for (const invite of created) {
    try {
      await internals.environment.mailer.send(
        invitationEmail(brand, {
          to: invite.email,
          url: linkFor(internals, invite.token),
          orgName: org?.name ?? "your org",
          inviterName: inviter.name,
          message: inviter.message,
          expiresAt: invite.expiresAt,
        }),
      );
      await internals.db
        .update(invitations)
        .set({ emailSentAt: new Date(), emailFailedAt: null })
        .where(eq(invitations.id, invite.id));
    } catch (error) {
      console.error("[core-platform] invitation email failed", describeError(error));
      failed.add(invite.id);
      await internals.db.update(invitations).set({ emailFailedAt: new Date() }).where(eq(invitations.id, invite.id));
      await recordChange(internals.db, {
        action: "platform:invitation:email-failed",
        orgId,
        actor: { type: "system", label: "core-platform mailer" },
        resourceType: "platform::Invitation",
        resourceId: invite.id,
        details: { email: invite.email },
      });
    }
  }
  return failed;
}

/** Inserts an invitation in the caller's transaction, replacing any unfinished one for the address. */
export async function insertInvitation(
  db: CorePlatformDatabase,
  input: {
    orgId: string;
    email: string;
    invitedBy: string | null;
    sourceAppId: string | null;
    roles: InvitationRole[];
    message: string | null;
    actor: Parameters<typeof recordChange>[1]["actor"];
    source: "console" | "cli";
  },
): Promise<Created & { replaced: boolean }> {
  const emailKey = keyOf(input.email);
  const replaced = await db
    .update(invitations)
    .set({ replacedAt: new Date() })
    .where(and(eq(invitations.orgId, input.orgId), eq(invitations.emailKey, emailKey), unfinished()))
    .returning({ id: invitations.id });
  for (const old of replaced) {
    await recordChange(db, {
      action: "platform:invitation:replaced",
      orgId: input.orgId,
      actor: input.actor,
      source: input.source,
      resourceType: "platform::Invitation",
      resourceId: old.id,
    });
  }
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 86_400_000);
  const [row] = await db
    .insert(invitations)
    .values({
      orgId: input.orgId,
      email: input.email.trim(),
      emailKey,
      invitedBy: input.invitedBy,
      sourceAppId: input.sourceAppId,
      roles: input.roles,
      message: input.message,
      tokenHash: hashToken(token),
      expiresAt,
      createdAt: now,
    })
    .returning({ id: invitations.id });
  if (!row) throw new Error("The invitation wasn't stored");
  await recordChange(db, {
    action: "platform:invitation:sent",
    orgId: input.orgId,
    appId: input.sourceAppId,
    actor: input.actor,
    source: input.source,
    resourceType: "platform::Invitation",
    resourceId: row.id,
    details: { email: emailKey, roles: input.roles, ...(input.sourceAppId ? { fromApp: input.sourceAppId } : {}) },
  });
  return { id: row.id, email: emailKey, token, expiresAt, replaced: replaced.length > 0 };
}

/** Invites people by email, optionally with roles; from an App's Members tab when `appId` is given (FR-001, FR-001a). */
export async function inviteMembers(access: Access, input: z.input<typeof inviteInput>): Promise<InviteResult[]> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const actor = actorFor(access);
  const inviter = userOf(access.identity);
  // Authorized before the input is checked, so a caller without the action learns nothing (constitution Principle II).
  if (input.appId !== undefined) {
    await requireAllowed(actor, "platform:member:manage", { type: "platform::App", id: String(input.appId) });
  } else {
    await requireAllowed(actor, "platform:user:manage");
  }
  const data = parse(inviteInput, input);
  if (data.appId) {
    if (data.roles.length === 0) throw invalidMessage("Choose at least one role in this App.");
    if (data.roles.some((role) => role.appId === null)) {
      throw invalidMessage("From an App, you can only give roles in Apps, not for the whole org.");
    }
  }
  await ensureReady(internals.authz);
  const addresses = [...new Map(data.emails.map((value) => [keyOf(value), value.trim()])).values()];
  const results: InviteResult[] = [];
  const created: Created[] = [];
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    if (data.appId && !(await liveApp(db, orgId, data.appId))) throw notFound();
    await checkInvitationRoles(actor, db, orgId, data.roles);
    const toInvite: string[] = [];
    for (const address of addresses) {
      const [member] = await db
        .select({ userId: users.id, status: orgMembers.status })
        .from(users)
        .innerJoin(orgMembers, and(eq(orgMembers.userId, users.id), eq(orgMembers.orgId, orgId)))
        .where(and(sql`lower(${users.email}) = ${keyOf(address)}`, isNull(users.removedAt)));
      if (member?.status === "suspended") results.push({ email: address, outcome: "reactivate-first" });
      else if (member && data.appId) {
        for (const role of data.roles) {
          try {
            await assignRoleAs(
              actor,
              { roleId: role.roleId, principal: { type: "user", id: member.userId }, appId: role.appId },
              { tx: db },
            );
          } catch (error) {
            if (!(error instanceof CorePlatformAdminError && error.code === "taken")) throw error;
          }
        }
        results.push({ email: address, outcome: "added-to-app" });
      } else if (member) results.push({ email: address, outcome: "already-member" });
      else toInvite.push(address);
    }
    await checkLimits(db, orgId, inviter.id, toInvite.length);
    for (const address of toInvite) {
      const row = await insertInvitation(db, {
        orgId,
        email: address,
        invitedBy: inviter.id,
        sourceAppId: data.appId ?? null,
        roles: data.roles,
        message: data.message ?? null,
        actor: actorOfIdentity(access.identity),
        source: "console",
      });
      created.push(row);
      results.push({ email: address, outcome: row.replaced ? "replaced" : "invited", invitationId: row.id });
    }
  });
  const failed = await sendEmails(internals, orgId, created, { name: inviter.name, message: data.message ?? null });
  return results.map((result) =>
    result.invitationId && failed.has(result.invitationId) ? { ...result, emailFailed: true } : result,
  );
}

type InvitationRow = typeof invitations.$inferSelect;

/** Who may manage an invitation: user admins, or the App's member managers for one sent from an App. */
async function authorizeInvitation(access: Access, row: InvitationRow | undefined) {
  const actor = actorFor(access);
  if (row?.sourceAppId) {
    const canApp = await access.check("platform:member:manage", { type: "platform::App", id: row.sourceAppId });
    if (canApp) return;
  }
  await requireAllowed(actor, "platform:user:manage");
  if (!row) throw notFound();
}

async function invitationIn(db: CorePlatformDatabase, orgId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.id, id), eq(invitations.orgId, orgId)));
  return row;
}

const isPending = (row: InvitationRow, now = new Date()) =>
  !row.acceptedAt && !row.revokedAt && !row.replacedAt && row.expiresAt > now;

/** Sends the invitation again with a new link; the old link stops working, and the expiry stays (FR-003). */
export async function resendInvitation(access: Access, input: { id: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const row = await invitationIn(internals.db, orgId, input.id);
  await authorizeInvitation(access, row);
  if (!row || !isPending(row))
    throw invalidMessage("Only a pending invitation can be resent. Invite the address again.");
  const token = newToken();
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await db
      .update(invitations)
      .set({ tokenHash: hashToken(token), emailFailedAt: null })
      .where(eq(invitations.id, row.id));
    await recordChange(db, {
      action: "platform:invitation:resent",
      orgId,
      appId: row.sourceAppId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Invitation",
      resourceId: row.id,
    });
  });
  const inviter = userOf(access.identity);
  const failed = await sendEmails(
    internals,
    orgId,
    [{ id: row.id, email: row.email, token, expiresAt: row.expiresAt }],
    { name: inviter.name, message: row.message },
  );
  return { id: row.id, emailFailed: failed.has(row.id) };
}

export async function revokeInvitation(access: Access, input: { id: string }): Promise<void> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const row = await invitationIn(internals.db, orgId, input.id);
  await authorizeInvitation(access, row);
  if (!row || !isPending(row)) throw invalidMessage("Only a pending invitation can be revoked.");
  const user = userOf(access.identity);
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await db.update(invitations).set({ revokedAt: new Date(), revokedBy: user.id }).where(eq(invitations.id, row.id));
    await recordChange(db, {
      action: "platform:invitation:revoked",
      orgId,
      appId: row.sourceAppId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Invitation",
      resourceId: row.id,
    });
  });
}

/** Records an expiry once, the first time the platform sees it (FR-028, research R4). */
export async function recordExpiry(
  db: CorePlatformDatabase,
  row: Pick<InvitationRow, "id" | "orgId" | "expiryRecordedAt">,
) {
  if (row.expiryRecordedAt) return;
  const marked = await db
    .update(invitations)
    .set({ expiryRecordedAt: new Date() })
    .where(and(eq(invitations.id, row.id), isNull(invitations.expiryRecordedAt)))
    .returning({ id: invitations.id });
  if (marked.length === 0) return;
  await recordChange(db, {
    action: "platform:invitation:expired",
    orgId: row.orgId,
    actor: { type: "system", label: "core-platform" },
    resourceType: "platform::Invitation",
    resourceId: row.id,
  });
}

/** Records every expiry not yet recorded, for the members list and `org housekeeping`. */
export async function recordExpiries(db: CorePlatformDatabase, orgId?: string): Promise<number> {
  const rows = await db
    .select({ id: invitations.id, orgId: invitations.orgId, expiryRecordedAt: invitations.expiryRecordedAt })
    .from(invitations)
    .where(
      and(
        unfinished(),
        isNull(invitations.expiryRecordedAt),
        sql`${invitations.expiresAt} <= now()`,
        orgId ? eq(invitations.orgId, orgId) : undefined,
      ),
    )
    .limit(1000);
  for (const row of rows) await recordExpiry(db, row);
  return rows.length;
}

async function pendingByToken(db: CorePlatformDatabase, token: string) {
  if (!token || token.length > 200) return null;
  const [row] = await db
    .select({ invitation: invitations, orgName: orgs.name, orgRemoved: orgs.removedAt })
    .from(invitations)
    .innerJoin(orgs, eq(orgs.id, invitations.orgId))
    .where(eq(invitations.tokenHash, hashToken(token)));
  if (!row) return null;
  const { invitation } = row;
  const expired = invitation.expiresAt <= new Date();
  if (expired && !invitation.acceptedAt && !invitation.revokedAt && !invitation.replacedAt)
    await recordExpiry(db, invitation);
  if (!isPending(invitation) || row.orgRemoved) return null;
  return { invitation, orgName: row.orgName };
}

/**
 * A new person through a social provider, while self sign-up is off: the provider verified the email, so a pending
 * invitation for that exact address, in an org that isn't removed, lets the account be created. They then accept it
 * from the invitation link.
 */
export function invitationProviderSignUpCheck(internals: DirectoryInternals) {
  return async (input: { email: string }) => {
    const rows = await internals.db
      .select({ invitation: invitations, orgRemoved: orgs.removedAt })
      .from(invitations)
      .innerJoin(orgs, eq(orgs.id, invitations.orgId))
      .where(eq(invitations.emailKey, keyOf(input.email)));
    return rows.some((row) => !row.orgRemoved && isPending(row.invitation) && row.invitation.expiresAt > new Date());
  };
}

/** The header the sign-up screen sends a pending invitation's token in, when self sign-up is off (FR-004). */
export const INVITATION_HEADER = "x-core-platform-invitation";

/** Feature 003's sign-up check: a pending invitation for this exact address allows creating the account. */
export function invitationSignUpCheck(internals: DirectoryInternals) {
  return async (input: { email: string; headers: Headers | undefined }) => {
    const token = input.headers?.get(INVITATION_HEADER);
    if (!token) return false;
    const found = await pendingByToken(internals.db, token);
    return found !== null && found.invitation.emailKey === keyOf(input.email);
  };
}

/** What a link is for. Every link that isn't pending gives the same "invalid", so no other state leaks. */
export async function getInvitation(directory: CorePlatformDirectory, token: string) {
  const internals = directoryInternalsOf(directory);
  const found = await pendingByToken(internals.db, token);
  if (!found) return { status: "invalid" as const };
  const [inviter] = found.invitation.invitedBy
    ? await internals.db.select({ name: users.name }).from(users).where(eq(users.id, found.invitation.invitedBy))
    : [];
  return {
    status: "pending" as const,
    orgName: found.orgName,
    inviterName: inviter?.name ?? null,
    email: found.invitation.email,
    requiresSso: await orgRequiresSso(internals.db, found.invitation.orgId),
  };
}

async function inviterActor(internals: DirectoryInternals, row: InvitationRow): Promise<AdminActor | null> {
  if (!row.invitedBy) return { kind: "operator", internals: internals.authz, orgId: row.orgId };
  const [inviter] = await internals.db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .innerJoin(orgMembers, and(eq(orgMembers.userId, users.id), eq(orgMembers.orgId, row.orgId)))
    .where(and(eq(users.id, row.invitedBy), eq(orgMembers.status, "active"), isNull(users.removedAt)));
  if (!inviter) return null;
  const identity: RequestIdentity = {
    principal: { type: "user", userId: inviter.id, email: inviter.email, name: inviter.name },
    orgId: row.orgId,
    appId: null,
    via: "session",
  };
  return actorFor(createAccess(internals.authz, identity, {}));
}

/** The signed-in person accepts (research R4, constitution Principle II v1.4.0: authorized by its proof). */
export async function acceptInvitation(
  identity: RequestIdentity,
  directory: CorePlatformDirectory,
  token: string,
): Promise<{ orgId: string; appId: string | null; skippedRoles: number }> {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const found = await pendingByToken(internals.db, token);
  if (!found) throw invalidMessage("This invitation isn't valid any more. Ask for a new one.");
  const { invitation } = found;
  const [account] = await internals.db
    .select({ email: users.email, verified: users.emailVerified })
    .from(users)
    .where(and(eq(users.id, person.id), isNull(users.removedAt)));
  if (!account) throw notFound();
  if (keyOf(account.email) !== invitation.emailKey) {
    throw invalidMessage(`This invitation is for ${invitation.email}. Sign in with that address to accept it.`);
  }
  if (!account.verified) throw invalidMessage("Verify your email address, then open the invitation again.");
  for (const check of internalsOf(internals.auth).parts.orgEntryChecks) {
    const result = await check({
      userId: person.id,
      orgId: invitation.orgId,
      ssoProviderId: identity.ssoProviderId ?? null,
    });
    if (result === "sso-required") {
      throw new CorePlatformAdminError(
        "sso-required",
        "This org requires single sign-on. Sign in through it to accept.",
      );
    }
  }
  await ensureReady(internals.authz);
  const actor = await inviterActor(internals, invitation);
  const applied: InvitationRole[] = [];
  const skipped: SkippedInvitationRole[] = [];
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, invitation.orgId);
    const [current] = await db.select().from(invitations).where(eq(invitations.id, invitation.id)).for("update");
    if (!current || !isPending(current))
      throw invalidMessage("This invitation isn't valid any more. Ask for a new one.");
    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, invitation.orgId), eq(orgMembers.userId, person.id)));
    if (membership?.status === "suspended") {
      throw invalidMessage("Your membership in this org is suspended. Ask an admin to reactivate it.");
    }
    if (!membership)
      await db.insert(orgMembers).values({ orgId: invitation.orgId, userId: person.id, status: "active" });
    for (const role of current.roles) {
      const reason = await skipReason(db, invitation.orgId, role);
      if (reason) {
        skipped.push({ ...role, reason });
        continue;
      }
      if (!actor) {
        skipped.push({ ...role, reason: "not-grantable" });
        continue;
      }
      try {
        await db.transaction(async (savepoint) => {
          await assignRoleAs(
            actor,
            { roleId: role.roleId, principal: { type: "user", id: person.id }, appId: role.appId },
            { tx: savepoint as unknown as CorePlatformDatabase, details: { invitationId: invitation.id } },
          );
        });
        applied.push(role);
      } catch (error) {
        if (!(error instanceof CorePlatformAdminError)) throw error;
        if (error.code === "taken") applied.push(role);
        else skipped.push({ ...role, reason: "not-grantable" });
      }
    }
    await db
      .update(invitations)
      .set({ acceptedAt: new Date(), acceptedBy: person.id, skippedRoles: skipped.length > 0 ? skipped : null })
      .where(eq(invitations.id, invitation.id));
    await recordChange(db, {
      action: "platform:invitation:accepted",
      orgId: invitation.orgId,
      appId: invitation.sourceAppId,
      actor: actorOfIdentity(identity),
      resourceType: "platform::Invitation",
      resourceId: invitation.id,
      details: { applied, skipped },
    });
  });
  if (identity.sessionId) await switchOrg(internals.auth, identity.sessionId, invitation.orgId);
  const appId = invitation.sourceAppId ?? applied.find((role) => role.appId)?.appId ?? null;
  return { orgId: invitation.orgId, appId, skippedRoles: skipped.length };
}

async function skipReason(
  db: CorePlatformDatabase,
  orgId: string,
  role: InvitationRole,
): Promise<SkippedInvitationRole["reason"] | null> {
  if (!(await roleFor(db, orgId, role.roleId))) return "role-removed";
  if (role.appId && !(await liveApp(db, orgId, role.appId))) return "app-removed";
  return null;
}
