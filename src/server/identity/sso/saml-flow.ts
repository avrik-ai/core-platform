/**
 * Ties a SAML response to the browser that started the sign-in.
 *
 * The plugin checks that a response answers a request the console made, but not that it came back to the browser
 * that made it. Someone could start a sign-in as themselves, stop before the last step, and have another person's
 * browser post their response: that person would then be signed in to the first one's account without knowing it,
 * and what they did there would be the first one's to read.
 *
 * Starting a sign-in sets a signed cookie holding the flow's relay state. The identity provider's post is
 * cross-site, so a browser leaves that cookie out. The console then answers with a page that posts the same form
 * again, this time from the console's own address, which sends the cookie. A response whose relay state isn't the
 * cookie's is refused.
 */
import "server-only";

import { createAuthMiddleware } from "better-auth/api";

import { randomBytes, timingSafeEqual } from "node:crypto";

export const ACS_PATH = "/sso/saml2/sp/acs/:providerId";
/** On the address the form is posted to the second time. */
const AGAIN = "again";

const attribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The page that posts the identity provider's form again from the console's own address. */
export function repostPage(action: string, form: { SAMLResponse: string; RelayState: string }): Response {
  const nonce = randomBytes(16).toString("base64");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Signing in</title></head><body><form method="post" action="${attribute(action)}"><input type="hidden" name="SAMLResponse" value="${attribute(form.SAMLResponse)}"><input type="hidden" name="RelayState" value="${attribute(form.RelayState)}"><noscript><button type="submit">Continue</button></noscript></form><script nonce="${nonce}">document.forms[0].submit();</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
    },
  });
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export type FlowCheck = "continue" | "post-again" | "refuse";

/**
 * What to do with a posted response: `started` is the relay state in this browser's cookie, if it sent one, and
 * `again` whether this is already the console's own second post.
 */
export function checkFlow(input: { relayState: string; started: string | null; again: boolean }): FlowCheck {
  if (input.started && same(input.started, input.relayState)) return "continue";
  return input.again ? "refuse" : "post-again";
}

type AcsContext = {
  path?: string;
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  request?: Request;
  getSignedCookie(name: string, secret: string): Promise<string | null | false | undefined>;
  redirect(url: string): unknown;
  context: {
    baseURL: string;
    secret: string;
    oauthConfig?: { storeStateStrategy?: string };
    createAuthCookie(name: string): { name: string };
  };
};

async function bind(ctx: AcsContext): Promise<Response | undefined> {
  const body = ctx.body as { SAMLResponse?: unknown; RelayState?: unknown } | null | undefined;
  // Without both, the plugin refuses the request itself: a response must answer a request the console made.
  if (typeof body?.SAMLResponse !== "string" || typeof body.RelayState !== "string" || !body.RelayState) return;
  // With state kept in the cookie alone, the plugin already needs the cookie to read it.
  if (ctx.context.oauthConfig?.storeStateStrategy === "cookie") return;
  const cookie = ctx.context.createAuthCookie("relay_state");
  const signed = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  const started = typeof signed === "string" && signed !== "" ? signed : null;
  const again = ctx.request ? new URL(ctx.request.url).searchParams.has(AGAIN) : true;
  const check = checkFlow({ relayState: body.RelayState, started, again });
  if (check === "continue") return;
  const origin = new URL(ctx.context.baseURL).origin;
  if (check === "refuse") {
    throw ctx.redirect(
      `${origin}/sign-in?error=invalid_state&error_description=${encodeURIComponent("This sign-in wasn't started in this browser. Start again.")}`,
    );
  }
  const action = `${ctx.context.baseURL.replace(/\/$/, "")}/sso/saml2/sp/acs/${encodeURIComponent(ctx.params?.providerId ?? "")}?${AGAIN}=1`;
  return repostPage(action, { SAMLResponse: body.SAMLResponse, RelayState: body.RelayState });
}

/** The Better Auth plugin that runs the check before the SSO plugin's callback. */
export const samlFlowPlugin = {
  id: "core-platform-saml-flow",
  hooks: {
    before: [
      {
        matcher: (ctx: { path?: string; method?: string; request?: Request }) =>
          ctx.path === ACS_PATH && (ctx.method ?? ctx.request?.method) === "POST",
        handler: createAuthMiddleware(async (ctx) => bind(ctx as unknown as AcsContext)),
      },
    ],
  },
};
