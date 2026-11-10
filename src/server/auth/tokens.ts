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
import { serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { jwks } from "../../db/schema/auth";
import { users } from "../../db/schema/identity";
import { recordAuthEvent } from "./audit";
import { bearerKey, verifyCredential } from "./credentials";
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
  iat: number;
  exp: number;
  jti: string;
};

function unauthenticated(message = "Send a valid session, API key or personal token."): never {
  throw new APIError(
    "UNAUTHORIZED",
    { code: "UNAUTHENTICATED", message },
    { "WWW-Authenticate": 'Bearer realm="core-platform"' },
  );
}

function notFound(): never {
  throw new APIError("NOT_FOUND", { code: "NOT_FOUND", message: "Not found" });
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

/** The installation's public keys, read from the database and cached for a minute. */
function publicKeys(environment: AuthEnvironment) {
  let cached: { at: number; set: ReturnType<typeof createLocalJWKSet>; kids: Set<string> } | undefined;
  return async (kid: string | undefined) => {
    const stale = !cached || Date.now() - cached.at > 60_000 || (kid !== undefined && !cached.kids.has(kid));
    if (stale) {
      // The same keys the JWKS publishes: live ones, and retired ones within the grace period.
      const graceStart = new Date(Date.now() - KEY_GRACE_SECONDS * 1000);
      const rows = await environment.db
        .select({ id: jwks.id, publicKey: jwks.publicKey, alg: jwks.alg })
        .from(jwks)
        .where(or(isNull(jwks.expiresAt), gt(jwks.expiresAt, graceStart)));
      const set: JSONWebKeySet = {
        keys: rows.map((row) => ({ ...JSON.parse(row.publicKey), kid: row.id, alg: row.alg ?? "EdDSA" })),
      };
      cached = { at: Date.now(), set: createLocalJWKSet(set), kids: new Set(rows.map((row) => row.id)) };
    }
    return cached?.set;
  };
}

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
    { method: "POST", path: "/auth/token", handle: forward(environment, "/core-platform/token") },
    {
      method: "GET",
      path: "/auth/jwks",
      handle: async (request) => {
        const response = await forward(environment, "/jwks")(request);
        const cached = new Response(response.body, response);
        cached.headers.set("cache-control", "public, max-age=300");
        return cached;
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
    if (value.startsWith("acp_")) {
      const credential = await verifyCredential(environment.db, value);
      return credential
        ? { principal: credential.principal, orgId: credential.orgId, appId: credential.appId, via: credential.via }
        : null;
    }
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
      const claims = payload as unknown as TokenClaims;
      if (claims.sub_type === "user") {
        const [user] = await environment.db
          .select({ email: users.email, name: users.name })
          .from(users)
          .where(eq(users.id, claims.sub));
        if (!user) return null;
        return {
          principal: { type: "user", userId: claims.sub, email: user.email, name: user.name },
          orgId: claims.org,
          appId: claims.app,
          via: "token",
        };
      }
      const [account] = await environment.db
        .select({ name: serviceAccounts.name })
        .from(serviceAccounts)
        .where(eq(serviceAccounts.id, claims.sub));
      if (!account) return null;
      return {
        principal: { type: "service_account", serviceAccountId: claims.sub, name: account.name },
        orgId: claims.org,
        appId: claims.app,
        via: "token",
      };
    } catch {
      return null;
    }
  });
}
