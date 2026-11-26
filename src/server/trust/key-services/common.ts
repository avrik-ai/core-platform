/** What every key-service adapter shares: its shape, its errors and loading its SDK. */
import "server-only";

export const KEY_SERVICE_IDS = ["aws-kms", "gcp-kms", "azure-key-vault", "vault-transit"] as const;
export type KeyServiceId = (typeof KEY_SERVICE_IDS)[number];

export type KeyService = {
  id: string;
  /** Encrypts `plaintext` with the key `keyRef`, binding it to `binding` where the service has associated data. */
  encrypt(keyRef: string, plaintext: Uint8Array, binding: string): Promise<{ keyRef: string; ciphertext: Uint8Array }>;
  decrypt(keyRef: string, ciphertext: Uint8Array, binding: string): Promise<Uint8Array>;
};

/**
 * A key service's failure. `transient` ones (unreachable, throttled, the service's own errors) are retried at startup;
 * the others (access denied, the wrong key, a missing SDK) aren't.
 */
export class KeyServiceError extends Error {
  override name = "KeyServiceError";
  readonly transient: boolean;
  constructor(message: string, transient: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.transient = transient;
  }
}

/**
 * Loads an optional SDK. The specifier is a variable and the bundler is told not to follow it, so a console build
 * never needs an SDK that isn't installed. A missing package is a permanent failure naming what to install.
 */
export async function loadOptional<T>(name: string, install: string): Promise<T> {
  try {
    return (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ name)) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
      throw new KeyServiceError(`${name} isn't installed. Install it with \`${install}\``, false, { cause: error });
    }
    throw error;
  }
}

/** Whether a failure with this HTTP status, or none (the request never got an answer), is worth retrying. */
export function transientStatus(status: number | undefined): boolean {
  return status === undefined || status === 408 || status === 429 || status >= 500;
}
