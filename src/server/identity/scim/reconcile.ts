/**
 * `core-platform scim reconcile`: every change an org's SCIM connections need for its members and teams to match the
 * SCIM tables, and, when applied, the same projection a SCIM request runs. A repair for drift, never on the request
 * path.
 */
import "server-only";

import { inArray } from "drizzle-orm";

import { users } from "../../../db/schema/identity";
import { services } from "../services";
import { applyChanges, orgChanges, type ProjectionChange } from "./projection";

export type ReconcileReport = {
  applied: boolean;
  changes: (ProjectionChange & { connection: string; email?: string })[];
};

/** The org's report. Needs connected services (command-services.ts). */
export async function reconcileOrg(orgId: string, options: { apply: boolean }): Promise<ReconcileReport> {
  const planned = await orgChanges(orgId);
  const emails = await emailsOf(
    planned.flatMap(({ changes }) => changes.flatMap((change) => ("userId" in change ? [change.userId] : []))),
  );
  if (options.apply) for (const { connection, changes } of planned) await applyChanges(connection, changes);
  return {
    applied: options.apply,
    changes: planned.flatMap(({ connection, changes }) =>
      changes.map((change) => ({
        ...change,
        connection: connection.id,
        ...("userId" in change && emails.has(change.userId) ? { email: emails.get(change.userId) } : {}),
      })),
    ),
  };
}

async function emailsOf(userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await services()
    .db.select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, userIds));
  return new Map(rows.map((row) => [row.id, row.email]));
}

/** One line for each change, as the command prints it. */
export function describeChange(change: ReconcileReport["changes"][number]): string {
  switch (change.kind) {
    case "add-member":
      return `add member ${change.email ?? change.userId}`;
    case "end-member":
      return `end membership of ${change.email ?? change.userId} (${change.reason} in SCIM)`;
    case "sync-team":
      return `${change.teamId ? "update" : "create"} team "${change.name}" with ${change.memberIds.length} member(s)`;
    case "remove-team":
      return `remove team ${change.teamId} (its group was deleted)`;
  }
}
