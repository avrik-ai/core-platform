/**
 * A product's authentication setup (contracts/server-auth.md). test-consumer type-checks it with the optional
 * Better Auth peers installed, as a product console would have them.
 */
import "server-only";

import {
  authenticateRequest,
  consoleMailer,
  createCorePlatformAuth,
  getEnabledProviders,
  type RequestIdentity,
  requireSession,
  type SwitchOrgResult,
  switchOrg,
  unauthenticated,
} from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

export const auth = createCorePlatformAuth({
  db: drizzle(new pg.Pool({ connectionString: process.env.DATABASE_URL })),
  baseURL: "https://console.example.com",
  secret: "consumer-secret-that-is-at-least-32-characters",
  mailer: consoleMailer(),
  brand: { name: "Consumer", primaryColor: "#1d4ed8" },
  socialProviders: { github: { clientId: "id", clientSecret: "secret" } },
});

export const { GET, POST } = auth.handler;
export const api = auth.apiHandler;

export async function currentOrg(): Promise<string | null> {
  const identity: RequestIdentity = await requireSession(auth, { requireOrg: true, returnTo: "/" });
  return identity.orgId;
}

export async function protectedRoute(request: Request): Promise<Response> {
  const identity = await authenticateRequest(auth, request);
  return identity ? Response.json({ org: identity.orgId, via: identity.via }) : unauthenticated();
}

export const providers = getEnabledProviders(auth);
export const change = (sessionId: string, orgId: string): Promise<SwitchOrgResult> => switchOrg(auth, sessionId, orgId);
