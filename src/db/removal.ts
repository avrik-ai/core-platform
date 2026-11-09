import { isNull, type SQL } from "drizzle-orm";

import type { apps, orgs, serviceAccounts, teams, users } from "./schema/index";

export type RemovableTable = typeof users | typeof orgs | typeof apps | typeof teams | typeof serviceAccounts;

/** The condition for rows that aren't removed. Use it in every query on a table with removed_at (research R9). */
export function notRemoved(table: RemovableTable): SQL {
  return isNull(table.removedAt);
}
