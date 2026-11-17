/**
 * Which screen an extension's Admin page shows when its feature isn't licensed for the org (FR-026): the upgrade
 * screen, or the page under the read-only notice. An item's `unlicensed` may choose per org; when that choice fails,
 * the page opens read-only, so settings in use never disappear behind the upgrade screen.
 */
import "server-only";

import type { ExtensionAdminItem } from "./types";

export async function unlicensedView(item: ExtensionAdminItem, orgId: string): Promise<"read-only" | "upgrade"> {
  if (typeof item.unlicensed !== "function") return item.unlicensed;
  try {
    const choice = await item.unlicensed({ orgId });
    return choice === "upgrade" ? "upgrade" : "read-only";
  } catch {
    return "read-only";
  }
}
