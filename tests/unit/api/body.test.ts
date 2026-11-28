// @vitest-environment node
/** Request bodies are read with a limit, counted as the bytes arrive, whatever the content-length header claims. */
import { describe, expect, it } from "vitest";

import { BodyTooLargeError, readBytes, readJsonBody } from "../../../src/server/api/body.ts";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", body, headers, duplex: "half" } as RequestInit);

function stream(chunks: number, size: number) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ >= chunks) return controller.close();
      controller.enqueue(new Uint8Array(size).fill(97));
    },
  });
}

describe("reading a request body with a limit", () => {
  it("returns a body within the limit, and an empty one", async () => {
    expect(new TextDecoder().decode(await readBytes(post("hello"), 5))).toBe("hello");
    expect(await readBytes(new Request("http://localhost/x"), 5)).toHaveLength(0);
    expect(await readJsonBody(post('{"a":1}'))).toEqual({ a: 1 });
  });

  it("refuses a body over the limit by its declared length, before reading", async () => {
    const declared = post("hello", { "content-length": "6000" });
    await expect(readBytes(declared, 5000)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("stops reading a body with no declared length once it passes the limit", async () => {
    // Endless 1 KiB chunks are on offer; reading stops soon after the 4 KiB limit.
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    await expect(readBytes(post(body), 4096)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(pulled).toBeLessThan(20);
    expect(await readBytes(post(stream(3, 1024)), 4096)).toHaveLength(3072);
  });

  it("reports text that isn't JSON as a syntax error", async () => {
    await expect(readJsonBody(post("not json"))).rejects.toBeInstanceOf(SyntaxError);
  });
});
