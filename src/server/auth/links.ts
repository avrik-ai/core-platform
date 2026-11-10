/**
 * Single-use links, superseded by newer ones (spec edge case "Expired or reused links", research R6). Better Auth's
 * verification token is stateless and valid until it expires, and sending a new reset link leaves older ones valid.
 * So each link sent is recorded by the SHA-256 of its token, a newer link of the same kind replaces the older record,
 * and a link without a record is refused. Checking a link consumes its record.
 */
import "server-only";

import { APIError } from "better-auth/api";
import { and, eq, like } from "drizzle-orm";

import { newId } from "../../db/ids";
import { verifications } from "../../db/schema/auth";
import type { AuthEnvironment, AuthHookContext, AuthParts } from "./internals";
import { createHash } from "node:crypto";

export type LinkKind = "verify-email" | "change-email" | "reset-password";

const PREFIX = "core-platform:link:";

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Records a link that was just sent, and forgets older links of the same kind for the same person. */
export async function trackLink(environment: AuthEnvironment, kind: LinkKind, userId: string, token: string) {
  const value = `${kind}:${userId}`;
  await environment.db.transaction(async (tx) => {
    await tx
      .delete(verifications)
      .where(and(like(verifications.identifier, `${PREFIX}%`), eq(verifications.value, value)));
    await tx.insert(verifications).values({
      id: newId(),
      identifier: `${PREFIX}${digest(token)}`,
      value,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
  });
}

/** Whether this is the newest link of its kind and hasn't been used. With `consume`, it can't be used again. */
async function checkLink(environment: AuthEnvironment, token: string, consume: boolean): Promise<boolean> {
  const identifier = `${PREFIX}${digest(token)}`;
  const rows = consume
    ? await environment.db.delete(verifications).where(eq(verifications.identifier, identifier)).returning()
    : await environment.db.select().from(verifications).where(eq(verifications.identifier, identifier));
  const row = rows[0];
  return Boolean(row && row.expiresAt.getTime() > Date.now());
}

function refuse(ctx: AuthHookContext): never {
  const callbackURL = typeof ctx.query?.callbackURL === "string" ? ctx.query.callbackURL : undefined;
  if (ctx.method === "GET" && callbackURL) {
    const target = new URL(callbackURL, ctx.context.baseURL);
    target.searchParams.set("error", "INVALID_TOKEN");
    throw ctx.redirect(callbackURL.startsWith("/") ? `${target.pathname}${target.search}` : target.toString());
  }
  throw new APIError("BAD_REQUEST", { code: "INVALID_TOKEN", message: "This link has expired or was already used." });
}

export function linkParts(environment: AuthEnvironment, parts: AuthParts) {
  parts.before.push(async (ctx) => {
    if (ctx.path === "/verify-email") {
      const token = String(ctx.query?.token ?? "");
      if (!(await checkLink(environment, token, true))) refuse(ctx);
    } else if (ctx.path === "/reset-password/:token") {
      if (!(await checkLink(environment, String(ctx.params?.token ?? ""), false))) refuse(ctx);
    } else if (ctx.path === "/reset-password") {
      if (!(await checkLink(environment, String(ctx.body?.token ?? ""), true))) refuse(ctx);
    }
  });
}
