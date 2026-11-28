/**
 * Audit records for account events (FR-029, T029). Each event's action, kind and org follow data-model.md.
 */
import "server-only";

import { getSessionFromCtx, isAPIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";

import { users } from "../../db/schema/identity";
import { verificationClaims } from "./accounts";
import { emailKey, recordAuthEvent } from "./audit";
import { emailChangedNotice } from "./emails";
import { type AuthEnvironment, type AuthHookContext, type AuthParts, authUser } from "./internals";
import { clearSignInFailures } from "./limits";

function pathOf(context: unknown): string | undefined {
  return (context as { path?: string } | null)?.path;
}

/** How the session was created, for the sign-in record. */
export function signInMethod(path: string | undefined): string {
  if (!path) return "server";
  if (path === "/sign-in/email") return "password";
  if (path === "/verify-email") return "email-verification";
  if (path.startsWith("/callback/")) return "social";
  if (path.startsWith("/sso/")) return "sso";
  return path;
}

function succeeded(ctx: AuthHookContext): boolean {
  return !isAPIError(ctx.context.returned);
}

export function auditParts(environment: AuthEnvironment, parts: AuthParts) {
  const { db } = environment;
  const record = (event: Parameters<typeof recordAuthEvent>[1]) => recordAuthEvent(db, event);

  parts.databaseHooks.userCreateAfter.push(async (user, context) => {
    await record({
      action: "platform:auth:sign-up",
      kind: "authentication",
      actor: { type: "user", id: String(user.id), label: String(user.email) },
      details: { method: signInMethod(pathOf(context)) },
    });
  });

  parts.options.push({
    emailVerification: {
      afterEmailVerification: async (user: { id: string; email: string }) => {
        await record({
          action: "platform:auth:email-verified",
          kind: "authentication",
          actor: { type: "user", id: user.id, label: user.email },
        });
      },
    },
    emailAndPassword: {
      onPasswordReset: async ({ user }: { user: { id: string; email: string } }) => {
        await clearSignInFailures(environment, user.email);
        await record({
          action: "platform:auth:password-reset",
          kind: "authentication",
          actor: { type: "user", id: user.id, label: user.email },
        });
      },
    },
  });

  parts.databaseHooks.sessionCreateAfter.push(async (session, context) => {
    const user = await authUser(context, db, String(session.userId));
    await record({
      action: "platform:auth:sign-in",
      kind: "authentication",
      orgId: (session.activeOrgId as string | null | undefined) ?? null,
      actor: { type: "user", id: String(session.userId), label: user?.email },
      details: { method: signInMethod(pathOf(context)), sessionId: session.id },
    });
  });

  parts.before.push(async (ctx) => {
    if (ctx.path !== "/sign-out") return;
    const current = await getSessionFromCtx(ctx);
    if (!current) return;
    await record({
      action: "platform:auth:sign-out",
      kind: "authentication",
      orgId: (current.session as { activeOrgId?: string | null }).activeOrgId ?? null,
      actor: { type: "user", id: current.user.id, label: current.user.email },
      details: { sessionId: current.session.id },
    });
  });

  parts.after.push(async (ctx) => {
    if (ctx.path === "/sign-in/email") {
      const returned = ctx.context.returned;
      if (!isAPIError(returned) || ![401, 403].includes(returned.statusCode)) return;
      const email = String(ctx.body?.email ?? "");
      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
      await record({
        action: "platform:auth:sign-in-failed",
        kind: "authentication",
        // An unknown email is never stored, only its HMAC (research R19).
        actor: user ? { type: "user", id: user.id } : { type: "system" },
        details: {
          reason: returned.body?.code ?? returned.status,
          ...(user ? {} : { emailKey: emailKey(environment.secret, email) }),
        },
      });
      return;
    }
    if (ctx.path === "/verify-email") {
      // Successful changes redirect, which Better Auth reports as an error, so this checks the stored email instead.
      const claims = verificationClaims(String(ctx.query?.token ?? ""));
      if (claims.requestType !== "change-email-verification" || !claims.userId || !claims.email) return;
      const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, claims.userId));
      if (!user || user.email !== claims.updateTo) return;
      await environment.mailer.send(emailChangedNotice(environment.brand, { to: claims.email, newEmail: user.email }));
      await record({
        action: "platform:auth:email-changed",
        kind: "authentication",
        actor: { type: "user", id: claims.userId, label: user.email },
        details: { previousEmailKey: emailKey(environment.secret, claims.email) },
      });
      return;
    }
    if (!succeeded(ctx)) return;
    const session = ctx.context.session as { user: { id: string; email: string } } | null | undefined;
    if (ctx.path === "/change-password" && session) {
      await record({
        action: "platform:auth:password-changed",
        kind: "authentication",
        actor: { type: "user", id: session.user.id, label: session.user.email },
      });
    } else if (["/revoke-session", "/revoke-sessions", "/revoke-other-sessions"].includes(ctx.path) && session) {
      await record({
        action: "platform:auth:session-revoked",
        kind: "authentication",
        actor: { type: "user", id: session.user.id, label: session.user.email },
        details: { scope: ctx.path.slice(1) },
      });
    }
  });
}
