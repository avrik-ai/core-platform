/**
 * Short-lived tokens (US4, FR-023 to FR-027, research R14). The JWT plugin signs them with Ed25519 keys kept in the
 * `jwks` table, and publishes the public keys at /api/core-platform/v1/auth/jwks. A session, a service account key or
 * a personal token is exchanged at POST /api/core-platform/v1/auth/token for a token that lasts 15 minutes.
 */
import "server-only";

import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { jwt, signJWT } from "better-auth/plugins/jwt";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from "jose";
import { z } from "zod";

import { newId } from "../../db/ids";
import { apiKeys, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { jwks } from "../../db/schema/auth";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { ERROR_STATUS, type ErrorCode, errorResponse } from "../api/errors";
import { consumeKeyRate } from "../keys/rate";
import { loadVerifiedState } from "../trust/state";
import { keysOf, rowVerifies, verifiedRows } from "../trust/verify";
import { recordAuthEvent } from "./audit";
import { bearerKey, resolveKeyIdentity, verifyCredential } from "./credentials";
import { type RequestIdentity, resolveSessionIdentityWith } from "./identity";
import type { AuthEnvironment, AuthInternals, AuthParts } from "./internals";

export const TOKEN_LIFETIME_SECONDS = 15 * 60;
const DAY = 24 * 60 * 60;
const KEY_ROTATION_SECONDS = 30 * DAY;
/** Retired keys stay published this long, far longer than any token lives (FR-026). */
const KEY_GRACE_SECONDS = 30 * DAY;
/** At most this much clock difference is tolerated when verifying (spec edge case "Clock differences"). */
export const CLOCK_TOLERANCE_SECONDS = 60;

export type TokenClaims = {
  iss: string;
  aud: string;
  sub: string;
  sub_type: "user" | "service_account";
  org: string;
  app: string | null;
  modules: string[];
  via: "session" | "api_key" | "personal_token";
  /** The api_keys id of the key or personal token exchanged; absent for sessions (feature 008, research R5). */
  cid?: string;
  iat: number;
  exp: number;
  jti: string;
};

function unauthenticated(message = "Send a valid session, API key or personal token."): never {
  throw new APIError(
    "UNAUTHORIZED",
    { error: "unauthenticated", message },
    { "WWW-Authenticate": 'Bearer realm="core-platform"' },
  );
}

function notFound(): never {
  throw new APIError("NOT_FOUND", { error: "not_found", message: "Not found." });
}

/** The error code for a status Better Auth answered with itself, such as its 429 or a body it couldn't parse. */
const STATUS_CODES: Record<number, ErrorCode> = {
  400: "invalid",
  401: "unauthenticated",
  403: "forbidden_origin",
  404: "not_found",
  405: "method_not_allowed",
  422: "invalid",
  429: "rate_limited",
};

/**
 * Rewraps a failed exchange as the one error shape (feature 008, research R9): Better Auth's own answers, such as its
 * rate limiter's 429 with `X-Retry-After`, become `{ error, message }`, with `retryAfter` and `Retry-After`.
 */
async function asErrorBody(response: Response): Promise<Response> {
  if (response.ok) return response;
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; message?: unknown };
  const code =
    typeof body.error === "string" && body.error in ERROR_STATUS
      ? (body.error as ErrorCode)
      : (STATUS_CODES[response.status] ?? (response.status >= 500 ? "internal" : "invalid"));
  const message = typeof body.message === "string" && body.message ? body.message : undefined;
  const headers: Record<string, string> = {};
  const challenge = response.headers.get("www-authenticate");
  if (challenge) headers["www-authenticate"] = challenge;
  const extra: Record<string, unknown> = {};
  if (code === "rate_limited") {
    const retry = Number(response.headers.get("x-retry-after") ?? response.headers.get("retry-after"));
    extra.retryAfter = Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : 60;
  }
  return errorResponse(code, message, extra, headers);
}

/** Forwards a versioned-API request to the Better Auth endpoint that serves it. */
function forward(environment: AuthEnvironment, path: string) {
  return async (request: Request) => {
    const instance = environment.instance.current;
    if (!instance) throw new Error("Authentication isn't ready yet.");
    const url = new URL(`/api/auth${path}`, environment.baseURL);
    url.search = new URL(request.url).search;
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
    return instance.handler(
      new Request(url, { method: request.method, headers: request.headers, ...(body ? { body } : {}) }),
    );
  };
}

/**
 * The installation's public keys: live ones, and retired ones within the grace period. Only keys whose records verify
 * (docs/security.md), so a key someone added with SQL is neither trusted nor published.
 */
export async function publishedKeySet(environment: AuthEnvironment): Promise<JSONWebKeySet> {
  const graceStart = new Date(Date.now() - KEY_GRACE_SECONDS * 1000);
  const rows = await environment.db
    .select()
    .from(jwks)
    .where(or(isNull(jwks.expiresAt), gt(jwks.expiresAt, graceStart)));
  const kept = await verifiedRows(environment.db, jwks, rows);
  // The installation's signed state covers its signing keys: an old key put back, or one removed, locks it, and then
  // no key is published, so no token verifies until an operator repairs it.
  const state = await loadVerifiedState(environment.db, await keysOf(environment.db), "install");
  if (state.locked) return { keys: [] };
  return { keys: kept.map((row) => ({ ...JSON.parse(row.publicKey), kid: row.id, alg: row.alg ?? "EdDSA" })) };
}

/** The installation's public keys, read from the database and cached for a minute. */
function publicKeys(environment: AuthEnvironment) {
  let cached: { at: number; set: ReturnType<typeof createLocalJWKSet>; kids: Set<string> } | undefined;
  return async (kid: string | undefined) => {
    const stale = !cached || Date.now() - cached.at > 60_000 || (kid !== undefined && !cached.kids.has(kid));
    if (stale) {
      const set = await publishedKeySet(environment);
      cached = {
        at: Date.now(),
        set: createLocalJWKSet(set),
        kids: new Set(set.keys.map((key) => String(key.kid))),
      };
    }
    return cached?.set;
  };
}

const shortLivedTokenSchema = z
  .strictObject({
    token: z.string().meta({ description: "An EdDSA-signed JWT." }),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "ShortLivedToken" });

const jsonWebKeySetSchema = z
  .strictObject({
    keys: z.array(
      z
        .object({ kid: z.string(), kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: z.string(), alg: z.string() })
        .loose(),
    ),
  })
  .meta({ id: "JsonWebKeySet" });

export function tokenParts(environment: AuthEnvironment, parts: AuthParts) {
  const jwtOptions = {
    jwt: { issuer: environment.baseURL, audience: environment.baseURL, expirationTime: "15m" },
    // Retired keys stay published for 30 days, far longer than any token lives (FR-026).
    jwks: { rotationInterval: KEY_ROTATION_SECONDS, gracePeriod: KEY_GRACE_SECONDS },
    // Better Auth would otherwise send a JWT of the whole user on every get-session response.
    disableSettingJwtHeader: true,
  };
  const internals = (): AuthInternals => ({
    instance: environment.instance.current as AuthInternals["instance"],
    environment,
    parts,
    options: {},
  });

  const exchange = createAuthEndpoint(
    "/core-platform/token",
    { method: "POST", body: z.object({ appId: z.string().optional() }).optional() },
    async (ctx) => {
      const headers = ctx.headers ?? new Headers();
      const key = bearerKey(new Request(environment.baseURL, { headers }));
      let subject: { sub: string; type: "user" | "service_account"; label?: string };
      let orgId: string;
      let credentialApp: string | null = null;
      let credentialId: string | null = null;
      let via: TokenClaims["via"];
      if (key) {
        const credential = await verifyCredential(environment.db, key);
        if (!credential) unauthenticated();
        subject =
          credential.principal.type === "user"
            ? { sub: credential.principal.userId, type: "user", label: credential.principal.email }
            : { sub: credential.principal.serviceAccountId, type: "service_account", label: credential.principal.name };
        orgId = credential.orgId;
        credentialApp = credential.appId;
        credentialId = credential.keyId;
        via = credential.via;
      } else {
        if (!(await getSessionFromCtx(ctx))) unauthenticated();
        const identity = await resolveSessionIdentityWith(internals(), headers);
        if (identity?.principal.type !== "user") unauthenticated();
        if (!identity.orgId) unauthenticated("Choose an organization first.");
        subject = { sub: identity.principal.userId, type: "user", label: identity.principal.email };
        orgId = identity.orgId;
        via = "session";
      }

      const requested = ctx.body?.appId;
      if (requested && credentialApp && requested !== credentialApp) notFound();
      const appId = requested ?? credentialApp;
      let modules: string[] = [];
      if (appId) {
        if (!z.uuid().safeParse(appId).success) notFound();
        const [app] = await environment.db
          .select({ enabledModules: apps.enabledModules })
          .from(apps)
          .where(and(eq(apps.id, appId), eq(apps.orgId, orgId), isNull(apps.removedAt)));
        if (!app) notFound();
        modules = app.enabledModules;
      }

      const iat = Math.floor(Date.now() / 1000);
      const claims = {
        sub: subject.sub,
        sub_type: subject.type,
        org: orgId,
        app: appId,
        modules,
        via,
        ...(credentialId ? { cid: credentialId } : {}),
        jti: newId(),
        iat,
        exp: iat + TOKEN_LIFETIME_SECONDS,
      };
      const token = await signJWT(ctx, { options: jwtOptions, payload: claims });
      await recordAuthEvent(environment.db, {
        action: "platform:auth:token-issued",
        kind: "authentication",
        orgId,
        appId,
        actor:
          subject.type === "user"
            ? { type: "user", id: subject.sub, label: subject.label }
            : { type: "service_account", id: subject.sub, label: subject.label },
        details: { via, jti: claims.jti },
      });
      return ctx.json({ token, expiresAt: new Date(claims.exp * 1000).toISOString() });
    },
  );

  parts.options.push({
    plugins: [jwt(jwtOptions), { id: "core-platform-tokens", endpoints: { exchangeToken: exchange } }],
    // The JWT plugin's own /token endpoint signs the whole user; the exchange above replaces it.
    disabledPaths: ["/token"],
    rateLimit: { customRules: { "/core-platform/token": { window: 60, max: 60 } } },
  });

  parts.apiRoutes.push(
    {
      method: "POST",
      path: "/auth/token",
      tag: "auth",
      api: {
        summary: "Exchange a session, a service account key or a personal token for a 15-minute token",
        description:
          "Send the key or personal token as `Authorization: Bearer`, or call with a session. The token names the org, and the App when `appId` is given or the credential is limited to one. Backends verify it with the keys at /auth/jwks.",
        auth: "any",
        body: z.object({
          appId: z.uuid().optional().meta({ description: "Limit the token to this App of the org." }),
        }),
        responses: { 200: shortLivedTokenSchema },
        errors: ["not_found", "invalid", "forbidden_origin", "rate_limited"],
      },
      handle: async (request) => asErrorBody(await forward(environment, "/core-platform/token")(request)),
    },
    {
      method: "GET",
      path: "/auth/jwks",
      tag: "auth",
      api: {
        summary: "The public keys that verify short-lived tokens, as a JSON Web Key Set",
        description:
          "Retired keys stay published for 30 days. Cache it for up to 5 minutes, and refetch for an unknown `kid`.",
        auth: "none",
        responses: { 200: jsonWebKeySetSchema },
      },
      handle: async () => {
        // Built here, not by Better Auth, so only keys whose records verify are published.
        return Response.json(await publishedKeySet(environment), {
          headers: { "cache-control": "public, max-age=300" },
        });
      },
    },
  );

  // authenticateRequest: API keys, personal tokens and short-lived tokens, verified locally (FR-022, FR-024, FR-025).
  const keys = publicKeys(environment);
  parts.credentialResolvers.push(async (request): Promise<RequestIdentity | null | undefined> => {
    const header = request.headers.get("authorization");
    if (!header) return undefined;
    const value = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    if (!value) return null;
    if (value.startsWith("acp_")) return resolveKeyIdentity(environment.db, value);
    let claims: TokenClaims;
    try {
      const kid = JSON.parse(Buffer.from(value.split(".")[0] ?? "", "base64url").toString()).kid as string | undefined;
      const set = await keys(kid);
      if (!set) return null;
      const { payload } = await jwtVerify(value, set, {
        issuer: environment.baseURL,
        audience: environment.baseURL,
        algorithms: ["EdDSA"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
      claims = payload as unknown as TokenClaims;
    } catch {
      return null;
    }
    // The console refuses at once what backends accept until `exp` (feature 008, research R5): a revoked, expired or
    // rotated-past-overlap credential named by `cid`, and a disabled or removed service account.
    let credential: { name: string; prefix: string; serviceAccount: boolean } | null = null;
    if (claims.cid !== undefined) {
      if (typeof claims.cid !== "string" || !z.uuid().safeParse(claims.cid).success) return null;
      const [key] = await environment.db
        .select({
          name: apiKeys.name,
          prefix: apiKeys.keyPrefix,
          serviceAccountId: apiKeys.serviceAccountId,
          userId: apiKeys.userId,
          revokedAt: apiKeys.revokedAt,
          expiresAt: apiKeys.expiresAt,
        })
        .from(apiKeys)
        .where(eq(apiKeys.id, claims.cid));
      if (!key || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) return null;
      if ((key.serviceAccountId ?? key.userId) !== claims.sub) return null;
      credential = { name: key.name, prefix: key.prefix, serviceAccount: key.serviceAccountId !== null };
    }
    const fromCredential = claims.cid ? { credentialId: claims.cid } : {};
    if (claims.sub_type === "user") {
      // As for a key or a session: the person is active, still a member of the token's org, and the org is live.
      // Backends accept the token until `exp`; the console refuses it at once.
      const { db } = environment;
      const [user] = await db.select().from(users).where(eq(users.id, claims.sub));
      if (!(await rowVerifies(db, users, user)) || !user || user.removedAt || user.status !== "active") return null;
      const [membership] = await db
        .select()
        .from(orgMembers)
        .where(and(eq(orgMembers.userId, claims.sub), eq(orgMembers.orgId, claims.org)));
      if (!(await rowVerifies(db, orgMembers, membership)) || !membership || membership.status !== "active")
        return null;
      const [org] = await db.select().from(orgs).where(eq(orgs.id, claims.org));
      if (!(await rowVerifies(db, orgs, org)) || !org || org.removedAt) return null;
      if (claims.app) {
        const [app] = await db.select().from(apps).where(eq(apps.id, claims.app));
        if (!(await rowVerifies(db, apps, app)) || !app || app.removedAt) return null;
      }
      return {
        principal: { type: "user", userId: claims.sub, email: user.email, name: user.name },
        orgId: claims.org,
        appId: claims.app,
        via: "token",
        ...fromCredential,
      };
    }
    const [account] = await environment.db
      .select({ name: serviceAccounts.name, status: serviceAccounts.status, removedAt: serviceAccounts.removedAt })
      .from(serviceAccounts)
      .where(eq(serviceAccounts.id, claims.sub));
    if (!account || account.removedAt || account.status !== "active") return null;
    // Requests with tokens exchanged for a key count against the key's limit (FR-013a).
    if (claims.cid && credential?.serviceAccount) await consumeKeyRate(environment.db, claims.cid);
    return {
      principal: { type: "service_account", serviceAccountId: claims.sub, name: account.name },
      orgId: claims.org,
      appId: claims.app,
      via: "token",
      ...fromCredential,
      ...(credential ? { credentialLabel: { name: credential.name, prefix: credential.prefix } } : {}),
    };
  });
}
