/** The ./api client (feature 008, task T048, contracts/api-client.md), against a stub fetch. */
import { describe, expect, it } from "vitest";

import { API_PREFIX, createCorePlatformClient, exchangeToken } from "../../../src/api/index.ts";

function stub(answer: (request: Request) => Response) {
  const seen: Request[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    seen.push(request);
    return answer(request);
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

describe("createCorePlatformClient", () => {
  it("sends the token to the console's API and returns typed data", async () => {
    const { fetch, seen } = stub(() => Response.json({ items: [], next: null }));
    const cp = createCorePlatformClient({ baseUrl: "https://console.example.com/", token: "acp_x", fetch });
    const { data, error } = await (
      cp as unknown as { GET: (path: string) => Promise<{ data: unknown; error: unknown }> }
    ).GET("/apps");
    expect(error).toBeUndefined();
    expect(data).toEqual({ items: [], next: null });
    expect(seen[0]?.url).toBe(`https://console.example.com${API_PREFIX}/apps`);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer acp_x");
  });

  it("returns errors as { error } rather than throwing", async () => {
    const { fetch } = stub(() => Response.json({ error: "not_found", message: "Not found." }, { status: 404 }));
    const cp = createCorePlatformClient({ baseUrl: "https://console.example.com", token: "acp_x", fetch });
    const { data, error } = await (
      cp as unknown as { GET: (path: string) => Promise<{ data: unknown; error: unknown }> }
    ).GET("/apps/x");
    expect(data).toBeUndefined();
    expect(error).toEqual({ error: "not_found", message: "Not found." });
  });

  it("asks getToken before each request", async () => {
    let n = 0;
    const { fetch, seen } = stub(() => Response.json({ items: [], next: null }));
    const cp = createCorePlatformClient({ baseUrl: "https://c.example.com", getToken: () => `t${++n}`, fetch });
    const get = (cp as unknown as { GET: (path: string) => Promise<unknown> }).GET;
    await get("/apps");
    await get("/apps");
    expect(seen.map((request) => request.headers.get("authorization"))).toEqual(["Bearer t1", "Bearer t2"]);
  });
});

describe("exchangeToken", () => {
  it("posts the App and returns the token", async () => {
    const { fetch, seen } = stub(() => Response.json({ token: "jwt", expiresAt: "2026-11-11T00:15:00.000Z" }));
    expect(await exchangeToken({ baseUrl: "https://c.example.com", token: "acp_x", appId: "a1", fetch })).toEqual({
      token: "jwt",
      expiresAt: "2026-11-11T00:15:00.000Z",
    });
    expect(await seen[0]?.json()).toEqual({ appId: "a1" });
  });

  it("throws the API's message when refused", async () => {
    const { fetch } = stub(() => Response.json({ error: "unauthenticated", message: "No." }, { status: 401 }));
    await expect(exchangeToken({ baseUrl: "https://c.example.com", token: "bad", fetch })).rejects.toThrow("No.");
  });
});
