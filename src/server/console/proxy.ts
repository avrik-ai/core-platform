/**
 * The console's proxy (feature 007, research R6). Next.js 16 runs proxy.ts on Node for every request, prefetches
 * included, and advises only optimistic cookie checks there. So it redirects requests with no session cookie to sign-in
 * and adds the shell's security headers, with a Content-Security-Policy for pages. It never reads the database: the page checks the session, membership and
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

/** Sources a product adds to the console's Content-Security-Policy, by directive. */
export type ContentSecurityPolicySources = {
  /** Where pages may load scripts from, besides the console's own. Scripts Next.js adds get the request's nonce. */
  scriptSrc?: string[];
  /** Where the browser may send requests: `fetch`, WebSockets and the like. */
  connectSrc?: string[];
  imgSrc?: string[];
  fontSrc?: string[];
  styleSrc?: string[];
  /** Other sites the pages may put in a frame. */
  frameSrc?: string[];
  /** Other sites a form on a page may post to. */
  formAction?: string[];
};

const SOURCE = /^[A-Za-z0-9*.:/\-_'+=]+$/;

/** A product's sources, checked: one with a space or a semicolon could add a directive of its own. */
export function checkedSources(sources: ContentSecurityPolicySources): ContentSecurityPolicySources {
  for (const [directive, values] of Object.entries(sources)) {
    for (const value of values ?? []) {
      if (typeof value !== "string" || !SOURCE.test(value)) {
        throw new Error(
          `createConsole: contentSecurityPolicy.${directive} has a source that isn't one: ${String(value)}`,
        );
      }
    }
  }
  return sources;
}

/**
 * The policy for one page: scripts only from the console itself and only with this request's nonce, which Next.js puts
 * on the scripts it adds, so script injected into a page doesn't run. Styles may be inline: components set them on
 * elements. Nothing may frame the console, change its base address, or post a form elsewhere.
 */
export function contentSecurityPolicy(nonce: string, sources: ContentSecurityPolicySources = {}): string {
  const development = process.env.NODE_ENV !== "production";
  const list = (...values: (string | undefined | false)[]) => values.filter(Boolean).join(" ");
  const extra = (values: string[] | undefined) => (values ?? []).join(" ");
  return [
    "default-src 'self'",
    // Next.js evaluates code in development, for fast refresh.
    `script-src ${list("'self'", `'nonce-${nonce}'`, "'strict-dynamic'", development && "'unsafe-eval'", extra(sources.scriptSrc))}`,
    `style-src ${list("'self'", "'unsafe-inline'", extra(sources.styleSrc))}`,
    `img-src ${list("'self'", "data:", "blob:", extra(sources.imgSrc))}`,
    `font-src ${list("'self'", "data:", extra(sources.fontSrc))}`,
    `connect-src ${list("'self'", extra(sources.connectSrc))}`,
    `frame-src ${list("'self'", extra(sources.frameSrc))}`,
    `form-action ${list("'self'", extra(sources.formAction))}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Pages get the policy. API routes, Next's own files and other files don't: they aren't documents the shell renders. */
const NO_POLICY = [/^\/api\//, /^\/_next\//, /\/[^/]+\.[A-Za-z0-9]+$/];

/** Whether the request came over https, as the browser saw it: the address, or what a proxy in front forwarded. */
function overHttps(request: NextRequest): boolean {
  return request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

/** Forwards the query string to the shell layout, which Next.js gives no search params (research R6). */
function next(internals: ConsoleInternals, request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set("x-core-platform-search", request.nextUrl.search);
  // The address, for the not-found page, which Next.js renders without the page's params.
  headers.set("x-core-platform-path", request.nextUrl.pathname);
  // A client's own values never reach a page.
  headers.delete("x-nonce");
  headers.delete("content-security-policy");
  const sources = internals.contentSecurityPolicy;
  if (sources === false || NO_POLICY.some((pattern) => pattern.test(request.nextUrl.pathname))) {
    return withHeaders(NextResponse.next({ request: { headers } }), overHttps(request));
  }
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64");
  const policy = contentSecurityPolicy(nonce, sources);
  // On the request, where Next.js reads the nonce for the scripts it adds, and a page can read it as `x-nonce`.
  headers.set("content-security-policy", policy);
  headers.set("x-nonce", nonce);
  const response = withHeaders(NextResponse.next({ request: { headers } }), overHttps(request));
  response.headers.set("content-security-policy", policy);
  return response;
}

export async function consoleProxy(internals: ConsoleInternals, request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  // The forwarded headers are set on every request, so a client's own x-core-platform-* headers never reach a page,
  // including pages whose last segment has a dot.
  if (OPEN.some((pattern) => pattern.test(pathname))) return next(internals, request);
  if (getSessionCookie(request, { cookiePrefix: "core-platform" })) return next(internals, request);
  const signIn = new URL("/sign-in", request.nextUrl);
  if (pathname !== "/") signIn.searchParams.set("callbackURL", `${pathname}${search}`);
  return withHeaders(NextResponse.redirect(signIn), overHttps(request));
}
