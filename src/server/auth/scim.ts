/**
 * SCIM 2.0 provisioning (US7, FR-019, FR-020, research R12), through @better-auth/scim. Each org's SCIM token is a
 * connection whose provisioning domain is the org. The plugin keeps the directory in its own tables; after each change
 * commits, this module brings the org's memberships and teams in line with them. (The plugin's projection callback runs
 * inside its transaction, where our separate connection can't see a person it has just created.)
 */
import "server-only";

import { scim } from "@better-auth/scim";
import { APIError, isAPIError } from "better-auth/api";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { sessions } from "../../db/schema/auth";
import { orgMembers, users } from "../../db/schema/identity";
import { moduleSeats } from "../../db/schema/license";
import {
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimTokens,
  scimUsers,
  teamScimLinks,
} from "../../db/schema/scim";
import { orgDomains } from "../../db/schema/sso";
import { teamMembers, teams } from "../../db/schema/teams";
import type { DescribedRoute, RawResponse, RouteApi } from "../api/describe";
import { recordAuthEvent } from "./audit";
import { hashesMatch, hashKey, parseScimToken } from "./credentials";
import { emailDomain } from "./domains";
import type { AuthEnvironment, AuthParts } from "./internals";

// The SCIM endpoints, described for the API document (feature 008, research R8). Their bodies and errors are RFC 7644's,
// not this API's, so the schemas stay generic.

const scimResource = z
  .object({})
  .catchall(z.unknown())
  .meta({ id: "ScimResource", description: "A SCIM resource or message, as RFC 7643 and RFC 7644 define it." });

const scimJson = (description: string): RawResponse => ({ contentType: "application/scim+json", description });

const listQuery = z.object({
  filter: z.string().optional().meta({ description: 'A SCIM filter, such as `userName eq "ana@example.com"`.' }),
  startIndex: z.coerce.number().int().min(1).optional(),
  count: z.coerce.number().int().min(0).optional(),
  attributes: z.string().optional(),
  excludedAttributes: z.string().optional(),
});

const projectionQuery = z.object({
  attributes: z.string().optional(),
  excludedAttributes: z.string().optional(),
});

function scimRoutes(): DescribedRoute[] {
  const endpoint = (method: string, path: string, api: Omit<RouteApi, "auth" | "errors">): DescribedRoute => ({
    method,
    path: `/scim/v2${path}`,
    tag: "scim",
    api: {
      ...api,
      auth: "scim",
      description: `${api.description ? `${api.description} ` : ""}Bodies and errors are SCIM's (RFC 7644), in application/scim+json.`,
      errors: [],
    },
  });
  const routes: DescribedRoute[] = [
    endpoint("GET", "/ServiceProviderConfig", {
      summary: "The SCIM features this service supports",
      responses: { 200: scimJson("The ServiceProviderConfig resource.") },
    }),
    endpoint("GET", "/Schemas", {
      summary: "The SCIM schemas this service uses",
      responses: { 200: scimJson("A ListResponse of Schema resources.") },
    }),
    endpoint("GET", "/Schemas/:id", {
      summary: "One SCIM schema",
      params: z.object({ id: z.string() }),
      responses: { 200: scimJson("A Schema resource.") },
    }),
    endpoint("GET", "/ResourceTypes", {
      summary: "The SCIM resource types this service serves",
      responses: { 200: scimJson("A ListResponse of ResourceType resources.") },
    }),
    endpoint("GET", "/ResourceTypes/:id", {
      summary: "One SCIM resource type",
      params: z.object({ id: z.string() }),
      responses: { 200: scimJson("A ResourceType resource.") },
    }),
  ];
  for (const [kind, singular] of [
    ["Users", "user"],
    ["Groups", "group"],
  ] as const) {
    const params = z.object({ id: z.string() });
    const effect = kind === "Users" ? "The person's org membership follows." : "The team and its members follow.";
    routes.push(
      endpoint("GET", `/${kind}`, {
        summary: `List or filter the org's provisioned ${kind.toLowerCase()}`,
        query: listQuery,
        responses: { 200: scimJson(`A ListResponse of ${singular} resources.`) },
      }),
      endpoint("POST", `/${kind}`, {
        summary: `Provision a ${singular}`,
        description: effect,
        query: projectionQuery,
        body: scimResource,
        responses: { 201: scimJson(`The created ${singular} resource.`) },
      }),
      endpoint("GET", `/${kind}/:id`, {
        summary: `One provisioned ${singular}`,
        params,
        query: projectionQuery,
        responses: { 200: scimJson(`The ${singular} resource.`) },
      }),
      endpoint("PUT", `/${kind}/:id`, {
        summary: `Replace a provisioned ${singular}`,
        description: effect,
        params,
        query: projectionQuery,
        body: scimResource,
        responses: { 200: scimJson(`The replaced ${singular} resource.`) },
      }),
      endpoint("PATCH", `/${kind}/:id`, {
        summary: `Change part of a provisioned ${singular} with a PatchOp`,
        description: effect,
        params,
        query: projectionQuery,
        body: scimResource,
        responses: { 200: scimJson(`The changed ${singular} resource.`), 204: null },
      }),
      endpoint("DELETE", `/${kind}/:id`, {
        summary: `Deprovision a ${singular}`,
        description: effect,
        params,
        responses: { 204: null },
      }),
    );
  }
  return routes;
}

const ALL_SCOPES = ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"] as const;

/** The org and connection a SCIM token belongs to, or null if it's malformed, unknown or revoked (FR-019). */
export async function verifyScimToken(db: CorePlatformDatabase, token: string) {
  const parsed = parseScimToken(token);
  if (!parsed) return null;
  const [row] = await db.select().from(scimTokens).where(eq(scimTokens.tokenPrefix, parsed.prefix));
  if (!row || !hashesMatch(row.tokenHash, hashKey(token)) || row.revokedAt) return null;
  return { id: row.id, orgId: row.orgId };
}

/** A SCIM error (RFC 7644 section 3.12), so identity providers show the reason. */
function scimRefusal(detail: string) {
  return new APIError("BAD_REQUEST", {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
    status: "400",
    scimType: "invalidValue",
    detail,
  });
}

/** Whether an email is in one of the org's verified domains: the only people its identity provider may manage. */
async function inVerifiedDomain(db: CorePlatformDatabase, orgId: string, email: string) {
  const [domain] = await db
    .select({ id: orgDomains.id })
    .from(orgDomains)
    .where(
      and(
        eq(orgDomains.orgId, orgId),
        eq(orgDomains.domain, emailDomain(email)),
        sql`${orgDomains.verifiedAt} is not null`,
      ),
    );
  return domain !== undefined;
}

const outsideDomains = (email: string) =>
  scimRefusal(`${email} isn't in one of the org's verified domains, so this connection can't manage it.`);

type Change = { action: string; details: Record<string, unknown> };

/** Brings one connection's memberships and teams in line with the plugin's directory. Returns what changed. */
export async function reconcileConnection(db: CorePlatformDatabase, connection: { id: string; orgId: string }) {
  const { id: connectionId, orgId } = connection;
  const changes: Change[] = [];
  const directory = await db
    .select({ scimUserId: scimUsers.id, userId: scimUsers.userId, active: scimUsers.active })
    .from(scimUsers)
    .where(eq(scimUsers.connectionId, connectionId));
  const deleted = await db
    .select({ userId: scimIdentityTombstones.userId })
    .from(scimIdentityTombstones)
    .where(eq(scimIdentityTombstones.connectionId, connectionId));
  const activeUsers = new Set(directory.filter((entry) => entry.active).map((entry) => entry.userId));
  const leaving = new Set([
    ...directory.filter((entry) => !entry.active).map((entry) => entry.userId),
    ...deleted.map((entry) => entry.userId).filter((userId) => !activeUsers.has(userId)),
  ]);

  for (const userId of activeUsers) {
    const added = await db
      .insert(orgMembers)
      .values({ orgId, userId, status: "active" })
      .onConflictDoNothing()
      .returning({ id: orgMembers.id });
    if (added.length > 0) changes.push({ action: "platform:scim:user-provisioned", details: { userId } });
  }
  for (const userId of leaving) {
    // Feature 009 (research R8): the cascade also releases the person's seats, which the change lists.
    const seats = (
      await db
        .select({ moduleId: moduleSeats.moduleId })
        .from(moduleSeats)
        .where(and(eq(moduleSeats.orgId, orgId), eq(moduleSeats.userId, userId)))
    )
      .map((row) => row.moduleId)
      .sort();
    // Deleting the membership also deletes the person's team memberships, role assignments and personal tokens in
    // this org (feature 002's foreign keys); sessions lose this as their current org (FR-020).
    const removed = await db
      .delete(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
      .returning({ id: orgMembers.id });
    await db
      .update(sessions)
      .set({ activeOrgId: null })
      .where(and(eq(sessions.userId, userId), eq(sessions.activeOrgId, orgId)));
    if (removed.length > 0)
      changes.push({
        action: "platform:scim:user-deactivated",
        details: { userId, ...(seats.length ? { releasedSeats: seats } : {}) },
      });
  }

  const groups = await db
    .select({ id: scimGroups.id, displayName: scimGroups.displayName })
    .from(scimGroups)
    .where(eq(scimGroups.connectionId, connectionId));
  const links = await db.select().from(teamScimLinks).where(eq(teamScimLinks.scimTokenId, connectionId));
  for (const group of groups) {
    const name = group.displayName.trim().slice(0, 200) || "SCIM group";
    let teamId = links.find((link) => link.scimGroupId === group.id)?.teamId;
    let changed = false;
    if (teamId) {
      const renamed = await db
        .update(teams)
        .set({ name })
        .where(and(eq(teams.id, teamId), sql`${teams.name} <> ${name}`))
        .returning({ id: teams.id });
      changed = renamed.length > 0;
    } else {
      const [team] = await db
        .insert(teams)
        .values({ orgId, name: await freeTeamName(db, orgId, name), description: "Provisioned through SCIM." })
        .returning({ id: teams.id });
      teamId = String(team?.id);
      await db.insert(teamScimLinks).values({ teamId, orgId, scimTokenId: connectionId, scimGroupId: group.id });
      changed = true;
    }
    const wanted = (
      await db
        .select({ userId: scimUsers.userId })
        .from(scimGroupMembers)
        .innerJoin(scimUsers, eq(scimUsers.id, scimGroupMembers.scimUserId))
        .where(and(eq(scimGroupMembers.groupId, group.id), eq(scimUsers.active, true)))
    ).map((row) => row.userId);
    if (wanted.length > 0) {
      const added = await db
        .insert(teamMembers)
        .values(wanted.map((userId) => ({ teamId: teamId as string, orgId, userId })))
        .onConflictDoNothing()
        .returning({ id: teamMembers.id });
      changed ||= added.length > 0;
    }
    const removed = await db
      .delete(teamMembers)
      .where(
        and(eq(teamMembers.teamId, teamId), wanted.length > 0 ? notInArray(teamMembers.userId, wanted) : sql`true`),
      )
      .returning({ id: teamMembers.id });
    changed ||= removed.length > 0;
    if (changed) changes.push({ action: "platform:scim:group-synced", details: { teamId, scimGroupId: group.id } });
  }
  // A group deleted in the identity provider removes its team.
  const gone = links.filter((link) => !groups.some((group) => group.id === link.scimGroupId));
  if (gone.length > 0) {
    const teamIds = gone.map((link) => link.teamId);
    await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
    await db
      .update(teams)
      .set({ removedAt: new Date() })
      .where(and(inArray(teams.id, teamIds), isNull(teams.removedAt)));
    await db.delete(teamScimLinks).where(inArray(teamScimLinks.teamId, teamIds));
    for (const link of gone)
      changes.push({ action: "platform:scim:group-synced", details: { teamId: link.teamId, removed: true } });
  }
  return changes;
}

/** A team name that doesn't clash with one of the org's teams, since names are unique in an org. */
async function freeTeamName(db: CorePlatformDatabase, orgId: string, name: string) {
  for (let attempt = 1; attempt < 50; attempt++) {
    const candidate = attempt === 1 ? name : `${name} (SCIM ${attempt})`.slice(0, 200);
    const [clash] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.orgId, orgId), sql`lower(${teams.name}) = lower(${candidate})`, isNull(teams.removedAt)));
    if (!clash) return candidate;
  }
  return `${name} (SCIM ${Date.now()})`.slice(0, 200);
}

export function scimParts(environment: AuthEnvironment, parts: AuthParts) {
  const { db } = environment;
  parts.options.push({
    plugins: [
      scim({
        connections: [],
        authentication: {
          verifyBearerToken: async ({ token }) => {
            const connection = await verifyScimToken(db, token);
            if (!connection) return null;
            await db.update(scimTokens).set({ lastUsedAt: new Date() }).where(eq(scimTokens.id, connection.id));
            return {
              connection: { id: connection.id, provisioningDomainId: connection.orgId },
              credentialId: connection.id,
              scopes: ALL_SCOPES,
            };
          },
        },
        identity: {
          // An org's identity provider manages only people in the org's verified domains, so it can't create, link or
          // later take over anyone else's account. Someone with an email in those domains is linked if they exist.
          resolveUser: async ({ provisioningDomainId, resource }) => {
            const email = resource.primaryEmail.trim().toLowerCase();
            if (!(await inVerifiedDomain(db, provisioningDomainId, email))) throw outsideDomains(email);
            const [existing] = await db
              .select({ id: users.id })
              .from(users)
              .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.removedAt)));
            return existing
              ? { action: "link" as const, userId: existing.id, profile: "manage" as const }
              : { action: "create" as const };
          },
        },
      }),
    ],
    rateLimit: { customRules: { "/scim/v2/*": { window: 60, max: 600 } } },
  });

  // After each change commits, bring memberships and teams in line, and audit what changed (FR-020, FR-029).
  parts.after.push(async (ctx) => {
    if (!ctx.path.startsWith("/scim/v2/") || ctx.method === "GET") return;
    const returned = ctx.context.returned;
    if (isAPIError(returned) && returned.statusCode >= 400) return;
    const token = /^Bearer\s+(\S+)$/i.exec(ctx.headers?.get("authorization") ?? "")?.[1];
    const connection = token ? await verifyScimToken(db, token) : null;
    if (!connection) return;
    for (const change of await reconcileConnection(db, connection)) {
      await recordAuthEvent(db, {
        action: change.action,
        kind: "admin_change",
        orgId: connection.orgId,
        actor: { type: "system", label: "SCIM" },
        details: { ...change.details, scimTokenId: connection.id },
      });
    }
  });

  // A SCIM change can't move an account's email out of the org's verified domains either, which would let the
  // org's identity provider take the account over with a password reset. An email that's already someone's is left to
  // the plugin: it's this person's, unchanged, or the plugin refuses it as taken.
  parts.databaseHooks.userUpdateBefore.push(async (data, context) => {
    if (typeof data.email !== "string") return;
    const endpoint = context as { path?: string; headers?: Headers } | null;
    if (!endpoint?.path?.startsWith("/scim/v2/")) return;
    const email = data.email.trim().toLowerCase();
    const [taken] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`);
    if (taken) return;
    const token = /^Bearer\s+(\S+)$/i.exec(endpoint.headers?.get("authorization") ?? "")?.[1];
    const connection = token ? await verifyScimToken(db, token) : null;
    if (!connection || !(await inVerifiedDomain(db, connection.orgId, email))) throw outsideDomains(email);
  });

  // The versioned API forwards SCIM to the plugin (contracts/http.md).
  parts.apiRoutes.push({
    method: "*",
    path: "/scim/v2/*",
    routes: scimRoutes,
    handle: async (request) => {
      const instance = environment.instance.current;
      if (!instance) throw new Error("Authentication isn't ready yet.");
      const source = new URL(request.url);
      const url = new URL(source.pathname.replace(/^.*\/api\/core-platform\/v1/, "/api/auth"), environment.baseURL);
      url.search = source.search;
      const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
      return instance.handler(
        new Request(url, { method: request.method, headers: request.headers, ...(body ? { body } : {}) }),
      );
    },
  });
}
