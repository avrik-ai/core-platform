/**
 * The `scim` provider: SCIM 2.0 through `@better-auth/scim`. Each SCIM token is a connection whose provisioning domain is
 * its org. The plugin keeps the directory in its own tables; after each change commits, the plugin below projects the
 * user or group it changed onto the org's members and teams (projection.ts). The projection can't run inside the
 * plugin's transaction, whose writes the provisioning API can't see yet.
 *
 * - An org's identity provider manages only people in the org's verified domains: it can't create, link or later move
 *   anyone else's account, which would let it take that account over with a password reset.
 * - 1,200 requests a minute per token, counted in `scim_request_counts`, so every instance of the console shares the
 *   count.
 */
import "server-only";

import { scim } from "@better-auth/scim";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { and, eq, lt, sql } from "drizzle-orm";

import { scimRequestCounts, scimTokens } from "../../../db/schema/scim";
import { emailDomain } from "../../auth/requirements";
import type { SignInProvider } from "../../extensions/types";
import { describeError } from "../../shared/log-error";
import { SCIM_PROVIDER } from "../declaration";
import { verifiedDomains } from "../domains";
import { learnAuthAddress, services } from "../services";
import {
  applyChanges,
  deletedGroupChanges,
  deletedUserChanges,
  groupChanges,
  type ScimConnection,
  userChanges,
} from "./projection";
import { bearerToken, verifyScimToken } from "./tokens";

/** Requests a token may make in a minute. */
export const SCIM_REQUESTS_PER_MINUTE = 1200;
const ALL_SCOPES = ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"] as const;

/** A SCIM error (RFC 7644 section 3.12), so identity providers show the reason. */
function scimRefusal(detail: string) {
  return new APIError("BAD_REQUEST", {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
    status: "400",
    scimType: "invalidValue",
    detail,
  });
}

const outsideDomains = (email: string) =>
  scimRefusal(
    `${email} isn't in one of the org's verified domains, or another org requires its domain, so this connection can't manage it.`,
  );

/**
 * Whether the org's identity provider may manage an email: one of the org's verified domains, and not a domain another
 * org requires (the provisioning API refuses those too, but only after the plugin has stored the user).
 */
async function manageable(orgId: string, email: string): Promise<boolean> {
  const domain = emailDomain(email);
  if (!(await verifiedDomains(orgId)).has(domain)) return false;
  const required = await services().db.execute<{ org_id: string }>(
    sql`select org_id from core_platform.sign_in_requirements where domain = ${domain}`,
  );
  return required.rows.every((row) => row.org_id === orgId);
}

const scimPlugin = scim({
  connections: [],
  authentication: {
    verifyBearerToken: async ({ token }) => {
      const connection = await verifyScimToken(token);
      if (!connection) return null;
      await services().db.update(scimTokens).set({ lastUsedAt: new Date() }).where(eq(scimTokens.id, connection.id));
      return {
        connection: { id: connection.id, provisioningDomainId: connection.orgId },
        credentialId: connection.id,
        scopes: ALL_SCOPES,
      };
    },
  },
  identity: {
    // Someone with an email in the org's verified domains is linked if they have an account.
    resolveUser: async ({ provisioningDomainId, resource }) => {
      const email = resource.primaryEmail.trim().toLowerCase();
      if (!(await manageable(provisioningDomainId, email))) throw outsideDomains(email);
      const found = await services().db.execute<{ id: string }>(
        sql`select id from core_platform.users where lower(email) = ${email} and removed_at is null`,
      );
      const existing = found.rows[0];
      return existing
        ? { action: "link" as const, userId: existing.id, profile: "manage" as const }
        : { action: "create" as const };
    },
  },
});

type AfterContext = {
  path?: string;
  method?: string;
  params?: Record<string, string>;
  headers?: Headers;
  request?: Request;
  context: { returned?: unknown };
};

/** The id of the resource a successful SCIM write changed: from the path, or from a created resource's body. */
async function changedId(ctx: AfterContext, param: "userId" | "groupId"): Promise<string | null> {
  if (ctx.params?.[param]) return ctx.params[param];
  const returned = ctx.context.returned;
  if (returned instanceof Response) {
    const body = (await returned
      .clone()
      .json()
      .catch(() => null)) as { id?: unknown } | null;
    return typeof body?.id === "string" ? body.id : null;
  }
  const id = (returned as { id?: unknown } | null | undefined)?.id;
  return typeof id === "string" ? id : null;
}

function failed(returned: unknown): boolean {
  if (isAPIError(returned)) return true;
  return returned instanceof Response && returned.status >= 400;
}

/**
 * Counts the request against its token's minute, and refuses it past the limit with SCIM's error and `Retry-After`.
 * Requests without a valid token are left to the plugin, which refuses them.
 */
async function limit(ctx: { headers?: Headers; request?: Request }): Promise<void> {
  const token = bearerToken(ctx.headers ?? ctx.request?.headers);
  const connection = token ? await verifyScimToken(token) : null;
  if (!connection) return;
  const now = Date.now();
  const windowStart = new Date(now - (now % 60_000));
  const [row] = await services()
    .db.insert(scimRequestCounts)
    .values({ tokenId: connection.id, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [scimRequestCounts.tokenId, scimRequestCounts.windowStart],
      set: { count: sql`${scimRequestCounts.count} + 1` },
    })
    .returning({ count: scimRequestCounts.count });
  const count = row?.count ?? 1;
  // A new minute: the token's earlier ones are done with.
  if (count === 1) {
    await services()
      .db.delete(scimRequestCounts)
      .where(and(eq(scimRequestCounts.tokenId, connection.id), lt(scimRequestCounts.windowStart, windowStart)));
  }
  if (count > SCIM_REQUESTS_PER_MINUTE) {
    throw new APIError(
      "TOO_MANY_REQUESTS",
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
        status: "429",
        detail: `This token has made ${SCIM_REQUESTS_PER_MINUTE} requests this minute. Try again shortly.`,
      },
      { "retry-after": String(Math.ceil((windowStart.getTime() + 60_000 - now) / 1000)) },
    );
  }
}

/**
 * After a SCIM write commits, project what it changed. A delete that finds its record already gone is the identity
 * provider trying again after an earlier delete whose projection failed: the record went, the membership or team
 * stayed, and nothing else would project it again. So that retry finishes what the first one left.
 */
async function project(ctx: AfterContext): Promise<void> {
  const returned = ctx.context.returned;
  const retriedDelete = (ctx.method ?? ctx.request?.method) === "DELETE" && statusOf(returned) === 404;
  if (failed(returned) && !retriedDelete) return;
  const token = bearerToken(ctx.headers ?? ctx.request?.headers);
  const connection: ScimConnection | null = token ? await verifyScimToken(token) : null;
  if (!connection) return;
  if (retriedDelete) {
    await finishDeletions(connection);
    return;
  }
  const path = ctx.path ?? "";
  if (path.startsWith("/scim/v2/Users")) {
    const id = await changedId(ctx, "userId");
    if (id) await applyChanges(connection, await userChanges(connection, id));
  } else if (path.startsWith("/scim/v2/Groups")) {
    const id = await changedId(ctx, "groupId");
    if (id) await applyChanges(connection, await groupChanges(connection, id));
  }
}

/** The HTTP status of what a SCIM endpoint returned, when it's an error or a response. */
function statusOf(returned: unknown): number | null {
  if (returned instanceof Response) return returned.status;
  if (isAPIError(returned)) return (returned as { statusCode?: number }).statusCode ?? null;
  return null;
}

/**
 * Ends the memberships and removes the teams whose SCIM user or group the connection no longer has. Each on its own,
 * and a failure is logged without failing the request: one that can't be done, such as ending the org's last Org
 * Owner, mustn't stop every later request.
 */
async function finishDeletions(connection: ScimConnection): Promise<void> {
  const pending = [...(await deletedUserChanges(connection)), ...(await deletedGroupChanges(connection))];
  for (const change of pending) {
    try {
      await applyChanges(connection, [change]);
    } catch (error) {
      console.error(
        `[core-platform] scim: couldn't ${change.kind === "end-member" ? "end a membership" : "remove a team"} its directory deleted: ${describeError(error)}`,
      );
    }
  }
}

/**
 * The platform's half of SCIM: each token's limit, the projection after each write, and the check that keeps an account's
 * email in the org's verified domains when SCIM changes it. An email that's already someone's is left to the plugin:
 * it's this person's, unchanged, or the plugin refuses it as taken.
 */
const projectionPlugin = {
  id: "core-platform-scim",
  init(context: { baseURL: string }) {
    learnAuthAddress(context);
    return {
      options: {
        databaseHooks: {
          user: {
            update: {
              before: async (data: Record<string, unknown>, context: unknown) => {
                if (typeof data.email !== "string") return;
                const endpoint = context as { path?: string; headers?: Headers } | null;
                if (!endpoint?.path?.startsWith("/scim/v2/")) return;
                const email = data.email.trim().toLowerCase();
                const taken = await services().db.execute(
                  sql`select 1 from core_platform.users where lower(email) = ${email}`,
                );
                if (taken.rows.length > 0) return;
                const token = bearerToken(endpoint.headers);
                const connection = token ? await verifyScimToken(token) : null;
                if (!connection || !(await manageable(connection.orgId, email))) throw outsideDomains(email);
              },
            },
          },
        },
      },
    };
  },
  hooks: {
    before: [
      {
        matcher: (ctx: { path?: string }) => (ctx.path ?? "").startsWith("/scim/v2/"),
        handler: createAuthMiddleware(async (ctx) => limit(ctx as unknown as { headers?: Headers })),
      },
    ],
    after: [
      {
        matcher: (ctx: { path?: string; method?: string; request?: Request }) =>
          (ctx.path ?? "").startsWith("/scim/v2/") && (ctx.method ?? ctx.request?.method) !== "GET",
        handler: createAuthMiddleware(async (ctx) => project(ctx as unknown as AfterContext)),
      },
    ],
  },
};

/**
 * SCIM signs nobody in, so it has no option on the sign-in screen and meets no requirement. It's a provider because
 * that's how an extension adds Better Auth plugins: the SCIM plugin, then the projection after it.
 */
export const scimProvider: SignInProvider = {
  id: SCIM_PROVIDER,
  plugins: [scimPlugin as never, projectionPlugin as never],
  // None from Better Auth, since `limit` counts per token. Better Auth counts by address and path, and only starts a new
  // count after a quiet minute, so it would refuse an identity provider's sustained sync.
  rateLimits: { "/scim/v2/*": false },
  satisfies: async () => false,
};
