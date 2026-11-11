/** The versioned API's error shape and paging helpers (feature 008, task T009, research R9). */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ERROR_STATUS, errorBody, errorResponse } from "../../../src/server/api/errors.ts";
import { limitOf, pageOf } from "../../../src/server/api/paging.ts";

describe("errorResponse", () => {
  it("answers { error, message } with the code's status and no caching", async () => {
    const response = errorResponse("not_found");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ error: "not_found", message: "Not found." });
    expect(errorBody.safeParse(body).success).toBe(true);
  });

  it("adds details and a Retry-After header", async () => {
    const response = errorResponse("rate_limited", undefined, { retryAfter: 12 });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(await response.json()).toMatchObject({ error: "rate_limited", retryAfter: 12 });
  });

  it("maps every code to a status", () => {
    for (const [code, status] of Object.entries(ERROR_STATUS)) {
      expect(errorResponse(code as keyof typeof ERROR_STATUS).status).toBe(status);
    }
  });

  it("allows /authz/decisions' problems by index", () => {
    const body = { error: "invalid", message: "x", problems: [{ index: 2, reason: "unknown org" }] };
    expect(errorBody.safeParse(body).success).toBe(true);
  });

  it("refuses a body that isn't an ErrorBody", () => {
    expect(errorBody.safeParse({ code: "NOT_FOUND", message: "x" }).success).toBe(false);
    expect(errorBody.safeParse({ error: "not_found" }).success).toBe(false);
  });
});

describe("paging", () => {
  it("clamps limit to 1 to 100", () => {
    expect(limitOf(new URL("http://x/?limit=500"))).toBe(100);
    expect(limitOf(new URL("http://x/?limit=0"))).toBe(25);
    expect(limitOf(new URL("http://x/"))).toBe(25);
    expect(limitOf(new URL("http://x/?limit=7"))).toBe(7);
  });

  it("describes a page as { items, next }", () => {
    const page = pageOf(z.object({ id: z.string() }));
    expect(page.safeParse({ items: [{ id: "a" }], next: null }).success).toBe(true);
    expect(page.safeParse([{ id: "a" }]).success).toBe(false);
  });
});
