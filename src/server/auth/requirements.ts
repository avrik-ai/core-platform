/**
 * Sign-in requirements (feature 012, research R5, data-model.md): a domain whose people must sign in through a
 * provider. core-platform keeps them itself, so they keep refusing password sign-in, password reset, social sign-in
 * and other ways in for the domain even when no extension provides the provider any more (FR-012). A provider can
 * only meet a requirement; it can never lift core's refusal. requirement-parts.ts enforces them.
 *
 * This module has no Better Auth import, so the operator CLI can use it.
 */
import "server-only";

import { and, eq } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { signInRequirements } from "../../db/schema/sign-in-requirements";
import type { SignInProvider, SignInRequirement } from "../extensions/types";
import { rowVerifies } from "../trust/verify";
import { recordAuthEvent } from "./audit";

export function emailDomain(email: string): string {
  return (email.split("@").at(-1) ?? "").trim().toLowerCase();
}

/**
 * The provider a requirement names when its record doesn't verify (docs/security.md). No provider satisfies it, so a
 * requirement changed with SQL still refuses password sign-in, rather than being dropped.
 */
export const UNVERIFIED_PROVIDER = "core-platform:unverified";

async function toRequirement(
  db: CorePlatformDatabase,
  row: typeof signInRequirements.$inferSelect,
): Promise<SignInRequirement> {
  const provider = (await rowVerifies(db, signInRequirements, row)) ? row.provider : UNVERIFIED_PROVIDER;
  return { orgId: row.orgId, domain: row.domain, provider, setBy: row.setBy, setAt: row.setAt };
}

/** The requirement for this email's domain, or null. One indexed read. */
export async function requirementFor(db: CorePlatformDatabase, email: string): Promise<SignInRequirement | null> {
  const domain = emailDomain(email);
  if (!domain) return null;
  const [row] = await db.select().from(signInRequirements).where(eq(signInRequirements.domain, domain));
  return row ? toRequirement(db, row) : null;
}

export async function listRequirements(db: CorePlatformDatabase, orgId: string): Promise<SignInRequirement[]> {
  const rows = await db
    .select()
    .from(signInRequirements)
    .where(eq(signInRequirements.orgId, orgId))
    .orderBy(signInRequirements.domain);
  return Promise.all(rows.map((row) => toRequirement(db, row)));
}

/** Whether a session signed in through `sessionProviderId` meets the requirement. No provider: nothing meets it. */
export async function meets(
  providers: readonly SignInProvider[],
  requirement: SignInRequirement,
  sessionProviderId: string | null,
): Promise<boolean> {
  const provider = providers.find((candidate) => candidate.id === requirement.provider);
  if (!provider || !sessionProviderId) return false;
  try {
    return await provider.satisfies({ sessionProviderId, requirement });
  } catch {
    return false;
  }
}

/** Where an org's sign-in through a provider starts: the first provider with an answer. */
export async function providerUrlFor(providers: readonly SignInProvider[], orgId: string): Promise<string | null> {
  for (const provider of providers) {
    const url = await provider.providerUrlFor?.(orgId).catch(() => null);
    if (url) return url;
  }
  return null;
}

export class SignInRequirementError extends Error {
  constructor(
    readonly code: "lockout" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "SignInRequirementError";
  }
}

export type RequirementActor =
  | { type: "user"; id: string; label?: string | undefined }
  | { type: "service_account"; id: string; label?: string | undefined }
  | { type: "system"; label?: string | undefined };

/**
 * Sets a requirement, audited as `platform:signin:requirement-set`. Refused with `lockout` unless the admin's own
 * session meets it, because everyone in the domain, the admin included, must then sign in that way (FR-015).
 */
export async function setRequirement(
  db: CorePlatformDatabase,
  providers: readonly SignInProvider[],
  input: {
    orgId: string;
    domain: string;
    provider: string;
    actor: RequirementActor;
    /** The provider that signed in the admin's session, and the admin's email. */
    session: { providerId: string | null; email: string } | null;
    source?: "auth" | "cli";
  },
): Promise<void> {
  const domain = input.domain.trim().toLowerCase();
  const requirement: SignInRequirement = {
    orgId: input.orgId,
    domain,
    provider: input.provider,
    setBy: input.actor.type === "user" ? input.actor.id : null,
    setAt: new Date(),
  };
  if (!providers.some((provider) => provider.id === input.provider)) {
    throw new SignInRequirementError("invalid", `No sign-in provider "${input.provider}" is installed.`);
  }
  if (input.session && emailDomain(input.session.email) === domain) {
    if (!(await meets(providers, requirement, input.session.providerId))) {
      throw new SignInRequirementError(
        "lockout",
        "Sign in through this provider before requiring it, so you aren't locked out.",
      );
    }
  }
  const [existing] = await db.select().from(signInRequirements).where(eq(signInRequirements.domain, domain));
  if (existing && existing.orgId !== input.orgId) {
    throw new SignInRequirementError("invalid", "Another org requires sign-in for this domain.");
  }
  if (existing) {
    await db
      .update(signInRequirements)
      .set({ provider: input.provider, setBy: requirement.setBy, setAt: requirement.setAt })
      .where(eq(signInRequirements.id, existing.id));
  } else {
    await db.insert(signInRequirements).values({
      orgId: input.orgId,
      domain,
      provider: input.provider,
      setBy: requirement.setBy,
    });
  }
  await recordAuthEvent(db, {
    kind: "admin_change",
    orgId: input.orgId,
    actor: input.actor,
    action: "platform:signin:requirement-set",
    resourceType: "SignInRequirement",
    resourceId: domain,
    source: input.source ?? "auth",
    details: { domain, provider: input.provider },
  });
}

/** Lifts a requirement, audited as `platform:signin:requirement-lifted`. Returns false when there was none. */
export async function liftRequirement(
  db: CorePlatformDatabase,
  input: { orgId: string; domain: string; actor: RequirementActor; source?: "auth" | "cli" },
): Promise<boolean> {
  const domain = input.domain.trim().toLowerCase();
  const [removed] = await db
    .delete(signInRequirements)
    .where(and(eq(signInRequirements.orgId, input.orgId), eq(signInRequirements.domain, domain)))
    .returning();
  if (!removed) return false;
  await recordAuthEvent(db, {
    kind: "admin_change",
    orgId: input.orgId,
    actor: input.actor,
    action: "platform:signin:requirement-lifted",
    resourceType: "SignInRequirement",
    resourceId: domain,
    source: input.source ?? "auth",
    details: { domain, provider: removed.provider },
  });
  return true;
}
