// @vitest-environment node
/** List screens load every page, up to a cap (code review 2026-11-11, P1 #17). */
import { describe, expect, it } from "vitest";

import { allPages, type DirectoryApi } from "../../../src/platform/directory/api.ts";

/** A list endpoint over `total` rows, answering pages of `limit` with a numeric cursor. */
function endpoint(total: number) {
  const calls: string[] = [];
  const api = (async (path: string) => {
    calls.push(path);
    const url = new URL(path, "http://x");
    const limit = Number(url.searchParams.get("limit"));
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = Math.min(start + limit, total);
    return {
      items: Array.from({ length: end - start }, (_, index) => start + index),
      next: end < total ? String(end) : null,
      canManage: true,
    };
  }) as unknown as DirectoryApi;
  return { api, calls };
}

describe("allPages", () => {
  it("follows next to the end, keeping the first page's other fields", async () => {
    const { api, calls } = endpoint(250);
    const list = await allPages<{ items: number[]; next: string | null; canManage: boolean }>(api, "/apps?q=a");
    expect(list.items).toHaveLength(250);
    expect(list.items.at(-1)).toBe(249);
    expect(list).toMatchObject({ canManage: true, next: null, truncated: false });
    expect(calls).toEqual(["/apps?q=a&limit=100", "/apps?q=a&limit=100&cursor=100", "/apps?q=a&limit=100&cursor=200"]);
  });

  it("stops at the cap and says the list went on", async () => {
    const { api } = endpoint(5000);
    const list = await allPages<{ items: number[]; next: string | null }>(api, "/org/teams", 300);
    expect(list.items).toHaveLength(300);
    expect(list.truncated).toBe(true);
  });

  it("isn't truncated when the list ends exactly at the cap", async () => {
    const { api } = endpoint(300);
    expect((await allPages<{ items: number[]; next: string | null }>(api, "/org/teams", 300)).truncated).toBe(false);
  });
});
