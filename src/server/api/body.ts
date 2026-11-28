/**
 * Reading a request's body with a limit. `request.json()` and `request.arrayBuffer()` read all of it into memory
 * whatever its size, and a `content-length` header is the sender's claim, so the bytes are counted as they arrive and
 * reading stops at the limit.
 */
import "server-only";

export class BodyTooLargeError extends Error {
  override name = "BodyTooLargeError";
}

/** Most JSON bodies: far above any real request, far below what would trouble the server. */
export const JSON_MAX_BYTES = 1 << 20;

/** The body's bytes, or BodyTooLargeError once more than `maxBytes` have arrived. */
export async function readBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length") ?? "0") > maxBytes) throw new BodyTooLargeError();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The body parsed as JSON, read with a limit. Throws BodyTooLargeError, or SyntaxError for text that isn't JSON. */
export async function readJsonBody(request: Request, maxBytes: number = JSON_MAX_BYTES): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await readBytes(request, maxBytes)));
}
