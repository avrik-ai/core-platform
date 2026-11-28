/**
 * Switching and landing (US3; research R10, R11): the orgs and Apps a person can reach, remembering the App they used,
 * where they land, and resolving an App for a page. Choosing the current org or App is an identity step (constitution
 * Principle II v1.4.0); every page in the chosen App is still checked with Cedar.
 */
import "server-only";

import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { roleAssignments } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teamMembers, teams } from "../../db/schema/teams";
import { recordAuthEvent } from "../auth/audit";
import type { RequestIdentity } from "../auth/identity";
import { type Access, accessContext, createAccess, snapshotFor } from "../authz/access";
import { builtinId } from "../authz/builtins";
import { ORG_OWNER_ROLE } from "../authz/grants";
import { holdingsFor } from "../authz/loader";
import { directoryOfAccess, notFound, orgOfAccess, userOf } from "./common";
import type { CorePlatformDirectory } from "./create-directory";
import { IMAGE_REF_PREFIX, pictureUrl } from "./images";
import { type DirectoryInternals, directoryForAuth, directoryInternalsOf } from "./internals";

export type MyOrg = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  current: boolean;
  scheduledForDeletion: boolean;
};

const logoOf = (internals: DirectoryInternals, imageId: string | null) =>
  imageId
    ? pictureUrl(internals.environment.secret, internals.environment.baseURL, `${IMAGE_REF_PREFIX}${imageId}`)
    : null;

/** Orgs the person is an active member of, plus orgs scheduled for deletion that they own (research R8). */
export async function myOrgs(identity: RequestIdentity, directory: CorePlatformDirectory): Promise<MyOrg[]> {
  const internals = directoryInternalsOf(directory);
  const person = userOf(identity);
  const active = await internals.db
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug, logo: orgs.logoImageId })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, person.id), eq(orgMembers.status, "active"), isNull(orgs.removedAt)))
    .orderBy(sql`${orgMembers.lastUsedAt} desc nulls last`, asc(orgs.name));
  const scheduled = await scheduledOrgsOwnedBy(internals, person.id);
  return [
    ...active.map((org) => ({
      id: org.id,
      name: org.name,
      slug: org.slug,
      logo: logoOf(internals, org.logo),
      current: org.id === identity.orgId,
      scheduledForDeletion: false,
    })),
    ...scheduled.map((org) => ({ ...org, logo: null, current: false, scheduledForDeletion: true })),
  ];
}

/** Orgs whose deletion can still be cancelled, where this person holds Org Owner directly or through a team. */
export async function scheduledOrgsOwnedBy(internals: DirectoryInternals, userId: string) {
  return (
    internals.db
      .selectDistinct({ id: orgs.id, name: orgs.name, slug: orgs.slug })
      .from(orgs)
      .innerJoin(roleAssignments, and(eq(roleAssignments.orgId, orgs.id), eq(roleAssignments.roleId, ORG_OWNER_ROLE())))
      // Only an active member, and through a team only while it exists (holdsOwner).
      .innerJoin(
        orgMembers,
        and(eq(orgMembers.orgId, orgs.id), eq(orgMembers.userId, userId), eq(orgMembers.status, "active")),
      )
      .leftJoin(teamMembers, and(eq(teamMembers.teamId, roleAssignments.teamId), eq(teamMembers.userId, userId)))
      .leftJoin(teams, and(eq(teams.id, teamMembers.teamId), isNull(teams.removedAt)))
      .where(
        and(
          isNotNull(orgs.removedAt),
          gt(orgs.restorableUntil, new Date()),
          isNull(roleAssignments.appId),
          or(eq(roleAssignments.userId, userId), isNotNull(teams.id)),
        ),
      )
  );
}

export type MyApp = { id: string; name: string; slug: string; lastUsed: boolean };

/** Apps the caller holds any role for, there or org-wide (research R10). */
export async function myApps(access: Access): Promise<MyApp[]> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const snapshot = await snapshotFor(accessContext(access).internals, orgId);
  const principal =
    access.identity.principal.type === "user"
      ? { type: "user" as const, id: access.identity.principal.userId }
      : { type: "service_account" as const, id: access.identity.principal.serviceAccountId };
  const live = await internals.db
    .select({ id: apps.id, name: apps.name, slug: apps.slug })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt)))
    .orderBy(sql`lower(${apps.name})`);
  const reachable = live.filter(
    (app) =>
      (!access.identity.appId || access.identity.appId === app.id) &&
      holdingsFor(snapshot, principal, app.id).holdings.length > 0,
  );
  const lastAppId =
    principal.type === "user"
      ? (
          await internals.db
            .select({ lastAppId: orgMembers.lastAppId })
            .from(orgMembers)
            .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, principal.id)))
        )[0]?.lastAppId
      : null;
  return reachable.map((app) => ({ ...app, lastUsed: app.id === lastAppId }));
}

/** Remembers the App the person switched to in this org, for landing next time (FR-024), and records the switch. */
export async function recordAppUsed(access: Access, input: { appId: string }): Promise<void> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const person = userOf(access.identity);
  if (!(await myApps(access)).some((app) => app.id === input.appId)) throw notFound();
  await internals.db.transaction(async (tx) => {
    await tx
      .update(orgMembers)
      .set({ lastAppId: input.appId })
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, person.id)));
    await recordAuthEvent(tx as never, {
      action: "platform:auth:app-switched",
      kind: "authentication",
      orgId,
      appId: input.appId,
      actor: { type: "user", id: person.id, label: person.email },
      resourceType: "platform::App",
      resourceId: input.appId,
    });
  });
}

export type Home =
  | { kind: "app"; appId: string; slug: string }
  | { kind: "org" }
  | { kind: "no-access"; admins: { name: string; image: string | null }[] };

const ADMIN_ROLES = () => [
  builtinId("role", "platform:org-owner"),
  builtinId("role", "platform:org-admin"),
  builtinId("role", "platform:user-admin"),
];

/** Where the person lands in the current org (FR-024, FR-025a). */
export async function homeFor(access: Access): Promise<Home> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const reachable = await myApps(access);
  const chosen = reachable.find((app) => app.lastUsed) ?? reachable[0];
  if (chosen) return { kind: "app", appId: chosen.id, slug: chosen.slug };
  const snapshot = await snapshotFor(accessContext(access).internals, orgId);
  const principal =
    access.identity.principal.type === "user"
      ? { type: "user" as const, id: access.identity.principal.userId }
      : { type: "service_account" as const, id: access.identity.principal.serviceAccountId };
  if (holdingsFor(snapshot, principal, null).holdings.length > 0) return { kind: "org" };
  const admins = await internals.db
    .select({ id: users.id, name: users.name, image: users.image })
    .from(roleAssignments)
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .innerJoin(orgMembers, and(eq(orgMembers.userId, users.id), eq(orgMembers.orgId, orgId)))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        isNull(roleAssignments.appId),
        inArray(roleAssignments.roleId, ADMIN_ROLES()),
        eq(orgMembers.status, "active"),
        isNull(users.removedAt),
      ),
    )
    .orderBy(desc(sql`${roleAssignments.roleId} = ${ORG_OWNER_ROLE()}`), asc(users.name))
    .limit(10);
  const seen = new Set<string>();
  const named = admins.filter((admin) => !seen.has(admin.id) && seen.add(admin.id)).slice(0, 5);
  const { secret, baseURL } = internals.environment;
  return {
    kind: "no-access",
    admins: named.map((admin) => ({ name: admin.name, image: pictureUrl(secret, baseURL, admin.image) })),
  };
}

/**
 * For an App's pages: resolves the App by id or address in the current org. A removed, unknown or unreachable App all
 * redirect the same way, to the home page with ?notice=app-unavailable, so the redirect reveals nothing (FR-025).
 */
export async function requireApp(
  directory: CorePlatformDirectory,
  input: { app: string; returnTo?: string; home?: string },
): Promise<{ access: Access; app: { id: string; name: string; slug: string } }> {
  const internals = directoryInternalsOf(directory);
  const { requireSession } = await import("../auth/identity");
  const { redirect } = await import("next/navigation");
  const identity = await requireSession(internals.auth, {
    requireOrg: true,
    ...(input.returnTo ? { returnTo: input.returnTo } : {}),
  });
  const found = await resolveApp(internals, identity, input.app);
  if (!found) return redirect(`${input.home ?? "/"}?notice=app-unavailable`);
  return { access: createAccess(internals.authz, identity, { appId: found.id }), app: found };
}

/** The App, when it's live in the current org and the person can reach it; otherwise null. */
export async function resolveApp(internals: DirectoryInternals, identity: RequestIdentity, app: string) {
  if (!identity.orgId || app.length > 200) return null;
  const access = createAccess(internals.authz, identity, {});
  const reachable = await myApps(access);
  const match = reachable.find((candidate) => candidate.id === app || candidate.slug === app);
  return match ? { id: match.id, name: match.name, slug: match.slug } : null;
}
