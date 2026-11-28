/**
 * The console's proxy (feature 007, research R6). Next.js 16 runs proxy.ts on Node for every request, prefetches
 * included, and advises only optimistic cookie checks there. So it redirects requests with no session cookie to sign-in
 * and adds the shell's security headers. It never reads the database: the page checks the session, membership and
 * every gate, and the proxy is never the only check (constitution Principle II).
 */
import "server-only";

import { type NextRequest, NextResponse } from "next/server";

import { getSessionCookie } from "better-auth/cookies";

import type { ConsoleInternals } from "./internals";
import { identityPagePattern } from "./routes";

/** Paths that establish identity, or aren't pages. They pass without a session, but still get the shell's headers. */
const OPEN = [identityPagePattern(), /^\/invite\//, /^\/api\//, /^\/_next\//, /\/[^/]+\.[A-Za-z0-9]+$/];

function withHeaders(response: NextResponse, secure: boolean): NextResponse {
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  // The console opens no windows that should reach back into it, and uses none of these device features.
  response.headers.set("cross-origin-opener-policy", "same-origin");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  // Over https only: on http, browsers ignore it, and local development mustn't be pinned to https.
  if (secure) response.headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  return response;
}

/** Whether the request came over https, as the browser saw it: the address, or what a proxy in front forwarded. */
function overHttps(request: NextRequest): boolean {
  return request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

/** Forwards the query string to the shell layout, which Next.js gives no search params (research R6). */
function next(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set("x-core-platform-search", request.nextUrl.search);
  // The address, for the not-found page, which Next.js renders without the page's params.
  headers.set("x-core-platform-path", request.nextUrl.pathname);
  return withHeaders(NextResponse.next({ request: { headers } }), overHttps(request));
}

export async function consoleProxy(_internals: ConsoleInternals, request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  // The forwarded headers are set on every request, so a client's own x-core-platform-* headers never reach a page,
  // including pages whose last segment has a dot.
  if (OPEN.some((pattern) => pattern.test(pathname))) return next(request);
  if (getSessionCookie(request, { cookiePrefix: "core-platform" })) return next(request);
  const signIn = new URL("/sign-in", request.nextUrl);
  if (pathname !== "/") signIn.searchParams.set("callbackURL", `${pathname}${search}`);
  return withHeaders(NextResponse.redirect(signIn), overHttps(request));
}
