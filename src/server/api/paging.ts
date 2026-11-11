/**
 * The versioned API's one paging shape (feature 008, research R9): `?cursor=&limit=` in, `{ items, next }` out. Cursors
 * are opaque; each list builds them from its own keyset.
 */
import "server-only";

import { z } from "zod";

export const PAGE_DEFAULT = 25;
export const PAGE_MAX = 100;

export const pageQuery = z.object({
  cursor: z.string().max(2000).optional().meta({ description: "The `next` value from the previous page." }),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).optional().meta({ description: "Default 25, at most 100." }),
});

/** A page of `item`: `next` is null on the last page. */
export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), next: z.string().nullable() });
}

/** For a list with a fixed small bound: every item, and no next page. */
export function wholeList<T>(items: T[]): { items: T[]; next: null } {
  return { items, next: null };
}

/** The `limit` query parameter, clamped to 1 to 100, or the default. */
export function limitOf(url: URL): number {
  const value = Number(url.searchParams.get("limit"));
  if (!Number.isInteger(value) || value < 1) return PAGE_DEFAULT;
  return Math.min(value, PAGE_MAX);
}
