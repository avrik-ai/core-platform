/**
 * Google Cloud KMS: `encrypt` and `decrypt` on a symmetric CryptoKey, named by its resource name
 * (`projects/…/locations/…/keyRings/…/cryptoKeys/…`), with the binding as additional authenticated data. Credentials
 * come from Application Default Credentials.
 */
import "server-only";

import { type KeyService, KeyServiceError, loadOptional } from "./common";

/** The parts of the SDK this uses, so tests can pass a fake. */
export type GcpKmsClient = {
  encrypt(request: {
    name: string;
    plaintext: Uint8Array;
    additionalAuthenticatedData: Uint8Array;
  }): Promise<[{ ciphertext?: Uint8Array | string | null }]>;
  decrypt(request: {
    name: string;
    ciphertext: Uint8Array;
    additionalAuthenticatedData: Uint8Array;
  }): Promise<[{ plaintext?: Uint8Array | string | null }]>;
};

type Sdk = { KeyManagementServiceClient: new () => GcpKmsClient };

/** gRPC codes worth retrying: CANCELLED, UNKNOWN, DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, ABORTED, INTERNAL, UNAVAILABLE. */
const TRANSIENT_CODES = new Set([1, 2, 4, 8, 10, 13, 14]);

function bytes(value: Uint8Array | string | null | undefined): Uint8Array | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? new Uint8Array(Buffer.from(value, "base64")) : value;
}

function failure(error: unknown): KeyServiceError {
  const coded = error as { code?: unknown; message?: string };
  const transient = typeof coded.code === "number" ? TRANSIENT_CODES.has(coded.code) : coded.code === undefined;
  return new KeyServiceError(coded.message ?? String(error), transient, { cause: error });
}

export async function gcpKms(options: { client?: GcpKmsClient } = {}): Promise<KeyService> {
  const client =
    options.client ??
    new (await loadOptional<Sdk>("@google-cloud/kms", "pnpm add @google-cloud/kms")).KeyManagementServiceClient();
  return {
    id: "gcp-kms",
    async encrypt(keyRef, plaintext, binding) {
      try {
        const [result] = await client.encrypt({
          name: keyRef,
          plaintext,
          additionalAuthenticatedData: Buffer.from(binding, "utf8"),
        });
        const ciphertext = bytes(result.ciphertext);
        if (!ciphertext) throw new KeyServiceError("Cloud KMS returned no ciphertext", false);
        return { keyRef, ciphertext };
      } catch (error) {
        throw error instanceof KeyServiceError ? error : failure(error);
      }
    },
    async decrypt(keyRef, ciphertext, binding) {
      try {
        const [result] = await client.decrypt({
          name: keyRef,
          ciphertext,
          additionalAuthenticatedData: Buffer.from(binding, "utf8"),
        });
        const plaintext = bytes(result.plaintext);
        if (!plaintext) throw new KeyServiceError("Cloud KMS returned no plaintext", false);
        return plaintext;
      } catch (error) {
        throw error instanceof KeyServiceError ? error : failure(error);
      }
    },
  };
}
