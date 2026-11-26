/**
 * Wrapped values: a secret held encrypted by a cloud key service (docs/security.md, "Keys in a cloud key service").
 *
 * A wrapped value is `cpw1.<provider>.<version>.<keyRef>.<ciphertext>`, with the key reference and the ciphertext in
 * base64url. It goes in the setting the plain value used: `CORE_PLATFORM_MASTER_KEY` (or its file) for the
 * installation key, one per version.
 *
 * Each value is bound to what it holds. The reader works out the binding from where it found the value
 * (`installation:<version>`, and for backends' secrets `backend:<id>:signing` and `backend:<id>:bundle:<version>`),
 * passes it to the key service as associated data where the service has it, and checks it again itself inside the
 * plaintext, which is the framed message `core-platform/wrapped/v1`, binding, secret. So a value made for one purpose
 * can't be presented as another, even with a key service that has no associated data.
 */
import "server-only";

import { KeyUnavailableError } from "./key-error";
import { KEY_SERVICE_IDS, KeyServiceError, type KeyServiceResolver, loadKeyService } from "./key-services";
import { message } from "./wire";

export const WRAPPED_FORMAT = "core-platform/wrapped/v1";

const WRAPPED = /^cpw1\.([a-z][a-z0-9-]{1,30})\.(0|[1-9][0-9]{0,5})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

export type WrappedValue = { provider: string; version: number; keyRef: string; ciphertext: Uint8Array };

export const bindings = {
  installation: (version: number) => `installation:${version}`,
  backendSigning: (backendId: string) => `backend:${backendId}:signing`,
  backendBundle: (backendId: string, version: number) => `backend:${backendId}:bundle:${version}`,
};

export function isWrapped(entry: string): boolean {
  return entry.startsWith("cpw1.");
}

/** Parses a wrapped value. `label` names where it was found, for the error; key material never appears in one. */
export function parseWrapped(entry: string, label: string): WrappedValue {
  const match = WRAPPED.exec(entry);
  if (!match) {
    throw new KeyUnavailableError(
      `${label} isn't a wrapped value. Wrapped values look like cpw1.<provider>.<version>.<key>.<ciphertext>, as \`core-platform trust wrap\` prints them.`,
    );
  }
  const provider = match[1] as string;
  if (!(KEY_SERVICE_IDS as readonly string[]).includes(provider)) {
    throw new KeyUnavailableError(
      `${label} names the key service "${provider}", which core-platform doesn't support. It supports ${KEY_SERVICE_IDS.join(", ")}.`,
    );
  }
  const keyRef = Buffer.from(match[3] as string, "base64url").toString("utf8");
  const ciphertext = new Uint8Array(Buffer.from(match[4] as string, "base64url"));
  if (keyRef.length === 0 || ciphertext.length === 0) throw new KeyUnavailableError(`${label} is incomplete.`);
  return { provider, version: Number(match[2]), keyRef, ciphertext };
}

export function formatWrapped(value: WrappedValue): string {
  return [
    "cpw1",
    value.provider,
    String(value.version),
    Buffer.from(value.keyRef, "utf8").toString("base64url"),
    Buffer.from(value.ciphertext).toString("base64url"),
  ].join(".");
}

/** What the key service encrypts: the format, the binding and the secret, framed. */
export function framePlaintext(binding: string, secret: Uint8Array): Buffer {
  return message(WRAPPED_FORMAT, binding, Buffer.from(secret).toString("base64url"));
}

/** The secret inside a plaintext, after checking its format and binding. Throws KeyUnavailableError otherwise. */
export function readPlaintext(plaintext: Uint8Array, binding: string, label: string): Uint8Array {
  const fields: string[] = [];
  const bytes = Buffer.from(plaintext);
  let offset = 0;
  while (offset < bytes.length && fields.length < 4) {
    if (offset + 4 > bytes.length) break;
    const length = bytes.readUInt32BE(offset);
    offset += 4;
    if (offset + length > bytes.length) break;
    fields.push(bytes.subarray(offset, offset + length).toString("utf8"));
    offset += length;
  }
  if (offset !== bytes.length || fields.length !== 3 || fields[0] !== WRAPPED_FORMAT) {
    throw new KeyUnavailableError(`${label} unwrapped to something that isn't a core-platform secret.`);
  }
  if (fields[1] !== binding) {
    throw new KeyUnavailableError(
      `${label} was wrapped for ${fields[1]}, not ${binding}. Use the value \`core-platform trust\` printed for this setting.`,
    );
  }
  const secret = new Uint8Array(Buffer.from(fields[2] as string, "base64url"));
  if (secret.length !== 32) throw new KeyUnavailableError(`${label} doesn't hold a 32-byte key.`);
  return secret;
}

/** Wraps a 32-byte secret with a key service, for `binding`. */
export async function wrapSecret(
  input: { provider: string; keyRef: string; version: number; binding: string; secret: Uint8Array },
  resolve: KeyServiceResolver = loadKeyService,
): Promise<string> {
  let result: { keyRef: string; ciphertext: Uint8Array };
  try {
    const service = await resolve(input.provider);
    result = await service.encrypt(input.keyRef, framePlaintext(input.binding, input.secret), input.binding);
  } catch (error) {
    throw keyServiceFailure(error, `${input.provider} key ${input.keyRef}`);
  }
  return formatWrapped({
    provider: input.provider,
    version: input.version,
    keyRef: result.keyRef,
    ciphertext: result.ciphertext,
  });
}

export type UnwrapRequest = { value: WrappedValue; binding: string; label: string };

export type UnwrapOptions = {
  resolve?: KeyServiceResolver;
  /** How long transient failures are retried, in milliseconds: 30 seconds unless a test shortens it. */
  retryWindowMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export const RETRY_WINDOW_MS = 30_000;
const BACKOFF_MS = [500, 1000, 2000, 4000, 8000];

/**
 * Unwraps each value, once. Transient failures (the service unreachable, throttling, its own errors) are retried with
 * backoff until the retry window has passed; anything else (access denied, the wrong key, a value made for something
 * else, a missing SDK) refuses at once. Errors are KeyUnavailableError, naming the setting, the provider and the key.
 */
export async function unwrapAll(requests: UnwrapRequest[], options: UnwrapOptions = {}): Promise<Uint8Array[]> {
  const resolve = options.resolve ?? loadKeyService;
  const windowMs = options.retryWindowMs ?? RETRY_WINDOW_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = options.now ?? Date.now;
  const results: Uint8Array[] = [];
  for (const request of requests) {
    const where = `${request.value.provider} key ${request.value.keyRef}`;
    const service = await resolve(request.value.provider).catch((error: unknown) => {
      throw keyServiceFailure(error, where, request.label);
    });
    const started = now();
    for (let attempt = 0; ; attempt++) {
      try {
        // Each attempt gets what's left of the window, so a call that hangs doesn't hold the start for longer.
        const plaintext = await withinWindow(
          service.decrypt(request.value.keyRef, request.value.ciphertext, request.binding),
          Math.max(windowMs - (now() - started), 1000),
        );
        results.push(readPlaintext(plaintext, request.binding, request.label));
        break;
      } catch (error) {
        if (error instanceof KeyUnavailableError) throw error;
        const transient = error instanceof KeyServiceError && error.transient;
        const elapsed = now() - started;
        if (!transient || elapsed >= windowMs) {
          throw keyServiceFailure(error, where, request.label, transient ? Math.round(elapsed / 1000) : undefined);
        }
        await sleep(Math.min(BACKOFF_MS[attempt] ?? 8000, Math.max(windowMs - elapsed, 0)));
      }
    }
  }
  return results;
}

/** A call's result, or a transient failure once `ms` have passed without one. */
async function withinWindow<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new KeyServiceError(`no answer within ${Math.round(ms / 1000)} seconds`, true)),
      ms,
    );
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function keyServiceFailure(error: unknown, where: string, label?: string, seconds?: number): KeyUnavailableError {
  if (error instanceof KeyUnavailableError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  const subject = label ? `${label} can't be unwrapped with ${where}` : `${where} can't be used`;
  const after = seconds === undefined ? "" : ` after trying for ${seconds} seconds`;
  return new KeyUnavailableError(`${subject}${after}: ${reason}`);
}
