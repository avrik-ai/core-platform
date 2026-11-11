/**
 * Billing grants (feature 009, US5, research R11): installation-level functions a billing system's own code calls,
 * with no Access and the actor `system`. A grant is the `entitlements` row for an org and module. Granting is an
 * upsert compared before writing, so a repeated billing event records nothing (FR-010). Grants and keys are
 * independent: one never changes the other (FR-011).
 */
import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { entitlements } from "../../db/schema/apps";
import { orgs } from "../../db/schema/identity";
import { CorePlatformAdminError } from "../auth/admin";
import type { AuditActor } from "../authz/audit";
import { notFound, recordChange } from "../directory/common";
import { MAX_STAGE_DAYS } from "./stage";

export type Grant = {
  orgId: string;
  moduleId: string;
  limits: { seats?: number; apps?: number };
  endsAt: Date | null;
  graceDays: number | null;
  readOnlyDays: number | null;
  createdAt: Date;
  updatedAt: Date;
};

export type GrantInput = {
  orgId: string;
  moduleId: string;
  limits?: { seats?: number; apps?: number };
  endsAt?: Date | null;
  graceDays?: number | null;
  readOnlyDays?: number | null;
};

const limit = z.number().int().min(1, "Limits must be positive integers.").max(1_000_000);
const length = z
  .number()
  .int()
  .min(0, `Lengths must be 0 to ${MAX_STAGE_DAYS} days.`)
  .max(MAX_STAGE_DAYS, `Lengths must be 0 to ${MAX_STAGE_DAYS} days.`);
const schema = z.object({
  orgId: z.uuid("The org id must be a UUID."),
  moduleId: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, "That isn't a module id."),
  limits: z.object({ seats: limit.optional(), apps: limit.optional() }).strict().optional(),
  endsAt: z.date().nullable().optional(),
  graceDays: length.nullable().optional(),
  readOnlyDays: length.nullable().optional(),
});

const invalid = (message: string) => new CorePlatformAdminError("invalid", message, { problems: [message] });

export const BILLING_ACTOR: AuditActor = { type: "system", label: "billing" };

type Options = {
  actor?: AuditActor;
  source?: "console" | "cli";
  /** Whether the module may be granted: the console's modules, or the CLI's module registry. */
  knownModule: (moduleId: string) => boolean | Promise<boolean>;
  now?: Date;
};

const shape = (row: {
  limits: unknown;
  expiresAt: Date | null;
  graceDays: number | null;
  readOnlyDays: number | null;
}) => ({
  limits: Object.fromEntries(
    Object.entries((row.limits ?? {}) as Record<string, number>).sort(([a], [b]) => a.localeCompare(b)),
  ),
  endsAt: row.expiresAt?.toISOString() ?? null,
  graceDays: row.graceDays,
  readOnlyDays: row.readOnlyDays,
});

/** Grants a module to an org, or changes its grant. Repeating the same grant changes nothing. */
export async function grantEntitlement(
  db: CorePlatformDatabase,
  input: GrantInput,
  options: Options,
): Promise<{ outcome: "granted" | "changed" | "unchanged" }> {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid(result.error.issues[0]?.message ?? "That grant isn't valid.");
  const data = result.data;
  if (!(await options.knownModule(data.moduleId)))
    throw invalid(`This console doesn't include the module "${data.moduleId}".`);
  const now = options.now ?? new Date();
  if (data.endsAt && data.endsAt.getTime() <= now.getTime()) throw invalid("The end date must be in the future.");
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, data.orgId));
  if (!org) throw notFound();
  const next = {
    limits: {
      ...(data.limits?.seats !== undefined ? { seats: data.limits.seats } : {}),
      ...(data.limits?.apps !== undefined ? { apps: data.limits.apps } : {}),
    },
    expiresAt: data.endsAt ?? null,
    graceDays: data.graceDays ?? null,
    readOnlyDays: data.readOnlyDays ?? null,
  };
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const where = and(eq(entitlements.orgId, data.orgId), eq(entitlements.moduleId, data.moduleId));
    const [existing] = await t.select().from(entitlements).where(where).for("update");
    if (existing && JSON.stringify(shape(existing)) === JSON.stringify(shape(next))) return { outcome: "unchanged" };
    if (existing) await t.update(entitlements).set(next).where(where);
    else await t.insert(entitlements).values({ orgId: data.orgId, moduleId: data.moduleId, ...next });
    const outcome = existing ? "changed" : "granted";
    await recordChange(t, {
      action: `entitlement.${outcome}`,
      orgId: data.orgId,
      actor: options.actor ?? BILLING_ACTOR,
      source: options.source ?? "console",
      resourceType: "platform::Entitlement",
      resourceId: data.moduleId,
      details: {
        module: data.moduleId,
        ...shape(next),
        ...(existing ? { before: shape(existing) } : {}),
      },
    });
    return { outcome };
  });
}

/** Revokes an org's grant for a module. Revoking a grant that isn't there changes nothing. */
export async function revokeEntitlement(
  db: CorePlatformDatabase,
  input: { orgId: string; moduleId: string },
  options: { actor?: AuditActor; source?: "console" | "cli" } = {},
): Promise<{ revoked: boolean }> {
  if (!z.uuid().safeParse(input.orgId).success) throw invalid("The org id must be a UUID.");
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const [row] = await t
      .delete(entitlements)
      .where(and(eq(entitlements.orgId, input.orgId), eq(entitlements.moduleId, input.moduleId)))
      .returning();
    if (!row) return { revoked: false };
    await recordChange(t, {
      action: "entitlement.revoked",
      orgId: input.orgId,
      actor: options.actor ?? BILLING_ACTOR,
      source: options.source ?? "console",
      resourceType: "platform::Entitlement",
      resourceId: input.moduleId,
      details: { module: input.moduleId, before: shape(row) },
    });
    return { revoked: true };
  });
}

/** The grants, for one org or every org. */
export async function listGrants(db: CorePlatformDatabase, input: { orgId?: string } = {}): Promise<Grant[]> {
  if (input.orgId !== undefined && !z.uuid().safeParse(input.orgId).success) return [];
  const rows = await db
    .select()
    .from(entitlements)
    .where(input.orgId ? eq(entitlements.orgId, input.orgId) : undefined)
    .orderBy(asc(entitlements.orgId), asc(entitlements.moduleId));
  return rows.map((row) => ({
    orgId: row.orgId,
    moduleId: row.moduleId,
    limits: row.limits ?? {},
    endsAt: row.expiresAt,
    graceDays: row.graceDays,
    readOnlyDays: row.readOnlyDays,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}
