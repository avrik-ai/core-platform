/**
 * The current org, without Better Auth's organization plugin, whose roles would compete with Cedar (US3, FR-011 to
 * FR-013, research R5). The current org is a session field, set only for an active member; the person's org list and
 * the switch are served by a small Better Auth plugin.
 */
import "server-only";

import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { auditLog } from "../../db/schema/audit";
import { sessions } from "../../db/schema/auth";
import { orgMembers, orgs } from "../../db/schema/identity";
import { recordAuthEvent } from "./audit";
import type { CorePlatformAuth } from "./create-auth";
import { orgEntry } from "./identity";
import { type AuthEnvironment, type AuthInternals, type AuthParts, internalsOf, type OrgEntryInput } from "./internals";

export type SwitchOrgResult = "ok" | "not-found" | "sso-required";

async function entryAllowed(
  environment: AuthEnvironment,
  parts: AuthParts,
  input: OrgEntryInput,
): Promise<SwitchOrgResult> {
  return orgEntry({ environment, parts } as AuthInternals, input);
}

/**
 * Feature 013 (research R8): in a single-org installation that allows self sign-up, someone who was never a member
 * joins its one org with no roles, the first time they open the console after signing in. It runs from page
 * resolution, outside Better Auth's sign-in transaction, since a social sign-in creates the account in that
 * transaction. Audited as `platform:signin:member-joined` with `via: "self-sign-up"`. False when the installation
 * isn't single-org or doesn't allow self sign-up, there's no org yet, or the person was ever a member (removed and
 * suspended members don't rejoin).
 */
export async function joinTheOrg(auth: CorePlatformAuth, userId: string): Promise<boolean> {
  const { environment } = internalsOf(auth);
  if (environment.orgMode !== "single" || !environment.selfSignUp) return false;
  const [org] = await environment.db
    .select({ id: orgs.id })
    .from(orgs)
    .where(isNull(orgs.removedAt))
    .orderBy(orgs.createdAt)
    .limit(1);
  if (!org) return false;
  // Removing or leaving deletes the membership, so the audit log is where a former member shows.
  const [former] = await environment.db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, org.id),
        eq(auditLog.resourceId, userId),
        inArray(auditLog.action, ["platform:member:removed", "platform:member:left"]),
      ),
    )
    .limit(1);
  if (former) return false;
  const joined = await environment.db
    .insert(orgMembers)
    .values({ orgId: org.id, userId, status: "active" })
    .onConflictDoNothing({ target: [orgMembers.orgId, orgMembers.userId] })
    .returning({ id: orgMembers.id });
  if (joined.length === 0) return false;
  await recordAuthEvent(environment.db, {
    kind: "admin_change",
    orgId: org.id,
    actor: { type: "user", id: userId },
    action: "platform:signin:member-joined",
    resourceType: "OrgMember",
    resourceId: userId,
    source: "auth",
    details: { via: "self-sign-up" },
  });
  return true;
}

async function markUsed(environment: AuthEnvironment, userId: string, orgId: string) {
  await environment.db
    .update(orgMembers)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.orgId, orgId)));
}

async function switchFor(
  environment: AuthEnvironment,
  parts: AuthParts,
  sessionId: string,
  orgId: string,
): Promise<SwitchOrgResult> {
  const [session] = await environment.db
    .select({ userId: sessions.userId, ssoProviderId: sessions.ssoProviderId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!session || !z.uuid().safeParse(orgId).success) return "not-found";
  const result = await entryAllowed(environment, parts, {
    userId: session.userId,
    orgId,
    ssoProviderId: session.ssoProviderId,
  });
  if (result !== "ok") return result;
  await environment.db.update(sessions).set({ activeOrgId: orgId }).where(eq(sessions.id, sessionId));
  await markUsed(environment, session.userId, orgId);
  await recordAuthEvent(environment.db, {
    action: "platform:auth:org-switched",
    kind: "authentication",
    orgId,
    actor: { type: "user", id: session.userId },
    details: { sessionId },
  });
  return "ok";
}

/**
 * Makes `orgId` the session's current org. A person who isn't an active member, an org that's removed and an org
 * that doesn't exist all give "not-found" (FR-012). An SSO-required org needs a session from its provider (FR-018).
 */
export async function switchOrg(auth: CorePlatformAuth, sessionId: string, orgId: string): Promise<SwitchOrgResult> {
  const internals = internalsOf(auth);
  return switchFor(internals.environment, internals.parts, sessionId, orgId);
}

/** The orgs a person is an active member of, most recently used first. */
async function memberOrgs(environment: AuthEnvironment, userId: string) {
  return environment.db
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, "active"), isNull(orgs.removedAt)))
    .orderBy(sql`${orgMembers.lastUsedAt} desc nulls last`, orgs.name);
}

export function orgParts(environment: AuthEnvironment, parts: AuthParts) {
  const plugin = {
    id: "core-platform-orgs",
    endpoints: {
      listMyOrgs: createAuthEndpoint(
        "/core-platform/orgs",
        { method: "GET", use: [sessionMiddleware] },
        async (ctx) => {
          const session = ctx.context.session.session as { activeOrgId?: string | null };
          const list = await memberOrgs(environment, ctx.context.session.user.id);
          return ctx.json({
            orgs: list.map((org) => ({ ...org, current: org.id === session.activeOrgId })),
          });
        },
      ),
      switchOrg: createAuthEndpoint(
        "/core-platform/switch-org",
        { method: "POST", body: z.object({ orgId: z.string() }), use: [sessionMiddleware] },
        async (ctx) => {
          const result = await switchFor(environment, parts, ctx.context.session.session.id, ctx.body.orgId);
          if (result === "not-found") {
            throw new APIError("NOT_FOUND", { code: "NOT_FOUND", message: "Not found" });
          }
          if (result === "sso-required") {
            throw new APIError("FORBIDDEN", {
              code: "SSO_REQUIRED",
              message: "This organization requires single sign-on.",
              ssoUrl: await parts.ssoUrlFor(ctx.body.orgId),
            });
          }
          return ctx.json({ status: "ok", orgId: ctx.body.orgId });
        },
      ),
    },
  };
  parts.options.push({ plugins: [plugin] });

  // At sign-in, people land in the org they used last, if they may still enter it, or in their only org.
  parts.databaseHooks.sessionCreateBefore.push(async (session) => {
    const userId = String(session.userId);
    const list = await memberOrgs(environment, userId);
    const ssoProviderId = (session.ssoProviderId as string | null | undefined) ?? null;
    const [lastUsed] = await environment.db
      .select({ orgId: orgMembers.orgId })
      .from(orgMembers)
      .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, "active"), isNotNull(orgMembers.lastUsedAt)))
      .orderBy(desc(orgMembers.lastUsedAt))
      .limit(1);
    const candidate = list.length === 1 ? list[0]?.id : list.find((org) => org.id === lastUsed?.orgId)?.id;
    if (!candidate) return session;
    if ((await entryAllowed(environment, parts, { userId, orgId: candidate, ssoProviderId })) !== "ok") return session;
    await markUsed(environment, userId, candidate);
    return { ...session, activeOrgId: candidate };
  });
}
