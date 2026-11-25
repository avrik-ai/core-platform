/**
 * Taking in what backends report for the audit log: decision records and module events, checked with the same rules
 * whichever way they arrive (docs/authz.md). All or nothing: one invalid record refuses the batch.
 */
import "server-only";

import { and, inArray, isNull } from "drizzle-orm";
import type { z } from "zod";

import { serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgs, users } from "../../db/schema/identity";
import { type ModuleEventRow, recordModuleEvents } from "../audit/write";
import { decisionRecordSchema, eventRecordSchema } from "./api-schemas";
import { type DecisionRecord, recordDecisions } from "./audit";
import { eventProblem } from "./events";
import type { AuthzInternals } from "./internals";

export type IngestContext = Pick<AuthzInternals, "db" | "definition">;
export type IngestProblem = { index: number; reason: string };
export type IngestResult = { ok: true; accepted: number } | { ok: false; message: string; problems: IngestProblem[] };

/** The most records one batch may hold. */
export const INGEST_LIMIT = 500;

const TOO_MANY = `Send 1 to ${INGEST_LIMIT} records.`;

function isBatch(records: unknown): records is unknown[] {
  return Array.isArray(records) && records.length >= 1 && records.length <= INGEST_LIMIT;
}

const recordSchema = decisionRecordSchema;

/** The timestamp inside a UUIDv7, in milliseconds. */
function uuidTime(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);
}

/** Why a record's times are outside the window backends may report in, or null. */
function timeProblem(record: { id: string; at: string }, now: number): string | null {
  const tooFar = (time: number) => time > now + 10 * 60_000 || time < now - 24 * 3_600_000;
  if (tooFar(Date.parse(record.at))) return "at is more than 10 minutes ahead or 24 hours behind";
  if (tooFar(uuidTime(record.id))) return "the id's timestamp is more than 10 minutes ahead or 24 hours behind";
  return null;
}

/** The labels for the people and service accounts records name: emails and names. */
async function principalLabels(
  db: AuthzInternals["db"],
  principals: { type: "user" | "service_account"; id: string }[],
): Promise<Map<string, string>> {
  const userIds = [...new Set(principals.filter((p) => p.type === "user").map((p) => p.id))];
  const accountIds = [...new Set(principals.filter((p) => p.type === "service_account").map((p) => p.id))];
  const labels = new Map<string, string>();
  if (userIds.length)
    for (const row of await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds)))
      labels.set(row.id, row.email);
  if (accountIds.length)
    for (const row of await db
      .select({ id: serviceAccounts.id, name: serviceAccounts.name })
      .from(serviceAccounts)
      .where(inArray(serviceAccounts.id, accountIds)))
      labels.set(row.id, row.name);
  return labels;
}

/** Why a decision record is invalid, or null (contracts/http.md, "Decision records"). */
function recordProblem(record: z.infer<typeof recordSchema>, now: number): string | null {
  const time = timeProblem(record, now);
  if (time) return time;
  if (record.items) {
    if (record.items.some((item) => item.resource.type !== record.resource.type))
      return "every item must have the record's resource type";
    const anyDenied = record.items.some((item) => item.decision === "deny");
    if ((record.decision === "deny") !== anyDenied)
      return "a batch's decision must be deny exactly when an item is denied";
    const union = new Set(record.items.flatMap((item) => item.policies));
    if (union.size !== new Set(record.policies).size || [...union].some((id) => !record.policies.includes(id)))
      return "a batch's policies must be the union of its items' policies";
  } else if (!record.resource.id) return "a single decision needs the resource's id";
  return null;
}

/** Records a backend's decisions, attributed to `source`, the backend's name. */
export async function ingestDecisions(context: IngestContext, records: unknown, source: string): Promise<IngestResult> {
  if (!isBatch(records)) return { ok: false, message: TOO_MANY, problems: [{ index: -1, reason: TOO_MANY }] };
  const now = Date.now();
  const problems: { index: number; reason: string }[] = [];
  const parsed: (z.infer<typeof recordSchema> & { index: number })[] = [];
  records.forEach((value, index) => {
    const result = recordSchema.safeParse(value);
    if (!result.success)
      problems.push({
        index,
        reason: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      });
    else {
      const problem = recordProblem(result.data, now);
      if (problem) problems.push({ index, reason: problem });
      else parsed.push({ ...result.data, index });
    }
  });
  const orgIds = [...new Set(parsed.map((record) => record.org))];
  const known = orgIds.length
    ? new Set(
        (await context.db.select({ id: orgs.id }).from(orgs).where(inArray(orgs.id, orgIds))).map((row) => row.id),
      )
    : new Set<string>();
  parsed.forEach((record) => {
    if (!known.has(record.org)) problems.push({ index: record.index, reason: "unknown org" });
  });
  if (problems.length > 0)
    return {
      ok: false,
      message: "Some records aren't valid; nothing was recorded.",
      problems: problems.sort((a, b) => a.index - b.index),
    };

  const labels = await principalLabels(
    context.db,
    parsed.map((record) => record.principal),
  );
  const rows: DecisionRecord[] = parsed.map((record) => ({
    id: record.id,
    at: new Date(record.at),
    orgId: record.org,
    appId: record.app ?? null,
    actor: {
      type: record.principal.type,
      id: record.principal.id,
      label: labels.get(record.principal.id) ?? record.principal.id,
    },
    source: source,
    action: record.action,
    resourceType: record.resource.type,
    resourceId: record.items ? null : (record.resource.id ?? null),
    allowed: record.decision === "allow",
    policies: record.policies,
    ...(record.items
      ? {
          items: record.items.map((item) => ({
            action: record.action,
            resourceType: item.resource.type,
            resourceId: item.resource.id,
            allowed: item.decision === "allow",
            policies: item.policies,
            ...(item.error ? { error: item.error } : {}),
          })),
        }
      : {}),
    details: { backend: source, ...(record.error ? { error: record.error } : {}) },
  }));
  await recordDecisions(context.db, rows, { ignoreDuplicates: true });
  await recordDecisions(context.db, rows, { ignoreDuplicates: true });
  return { ok: true, accepted: rows.length };
}

/** Records a backend's module events, attributed to `source`, the backend's name. */
export async function ingestEvents(context: IngestContext, records: unknown, source: string): Promise<IngestResult> {
  if (!isBatch(records)) return { ok: false, message: TOO_MANY, problems: [{ index: -1, reason: TOO_MANY }] };
  const now = Date.now();
  const problems: { index: number; reason: string }[] = [];
  const parsed: (z.infer<typeof eventRecordSchema> & { index: number })[] = [];
  records.forEach((value, index) => {
    const result = eventRecordSchema.safeParse(value);
    if (!result.success)
      problems.push({
        index,
        reason: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      });
    else {
      const problem = timeProblem(result.data, now);
      if (problem) problems.push({ index, reason: problem });
      else parsed.push({ ...result.data, index });
    }
  });
  // Every App an org has had, removed ones too: an event recorded before its App was removed still belongs.
  const orgIds = [...new Set(parsed.map((record) => record.org))];
  const live = orgIds.length
    ? new Set(
        (
          await context.db
            .select({ id: orgs.id })
            .from(orgs)
            .where(and(inArray(orgs.id, orgIds), isNull(orgs.removedAt)))
        ).map((row) => row.id),
      )
    : new Set<string>();
  const appsByOrg = new Map<string, Set<string>>();
  if (live.size)
    for (const row of await context.db
      .select({ id: apps.id, orgId: apps.orgId })
      .from(apps)
      .where(inArray(apps.orgId, [...live]))) {
      const set = appsByOrg.get(row.orgId) ?? new Set<string>();
      set.add(row.id);
      appsByOrg.set(row.orgId, set);
    }
  const allModules = new Set([...context.definition.modules.keys()]);
  const rows: ModuleEventRow[] = [];
  const labels = await principalLabels(
    context.db,
    parsed.flatMap((record) => (record.principal ? [record.principal] : [])),
  );
  for (const record of parsed) {
    if (!live.has(record.org)) {
      problems.push({ index: record.index, reason: "the org isn't available" });
      continue;
    }
    const orgApps = appsByOrg.get(record.org) ?? new Set<string>();
    const resource = record.resource
      ? { type: record.resource.type, id: record.resource.id ?? "", appId: record.app ?? null }
      : undefined;
    // On delivery the module gate is lifted (FR-012): every App of the org counts, with every module on.
    const checked = eventProblem(
      context.definition,
      {
        apps: orgApps,
        disabledApps: new Set(),
        appModules: new Map([...orgApps].map((app) => [app, allModules])),
      },
      {
        org: record.org,
        callerOrg: record.principal ? record.org : undefined,
        credentialApp: null,
        requestApp: null,
        app: resource ? null : (record.app ?? null),
        boundModule: null,
        action: record.action,
        resource,
        details: record.details,
      },
    );
    if ("reason" in checked) {
      problems.push({ index: record.index, reason: checked.reason });
      continue;
    }
    rows.push({
      id: record.id,
      at: new Date(record.at),
      orgId: record.org,
      appId: checked.appId,
      module: checked.module,
      actor: record.principal
        ? {
            type: record.principal.type,
            id: record.principal.id,
            label: labels.get(record.principal.id) ?? record.principal.id,
          }
        : { type: "system", label: source },
      action: record.action,
      resourceType: record.resource?.type ?? null,
      resourceId: record.resource?.id ?? null,
      source: source,
      details: checked.details,
    });
  }
  if (problems.length > 0)
    return {
      ok: false,
      message: "Some events aren't valid; nothing was recorded.",
      problems: problems.sort((a, b) => a.index - b.index),
    };
  await recordModuleEvents(context.db, rows, { ignoreDuplicates: true });
  await recordModuleEvents(context.db, rows, { ignoreDuplicates: true });
  return { ok: true, accepted: rows.length };
}
