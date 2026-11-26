/**
 * An in-process key service for tests: AES-256-GCM with a fixed key, the binding as associated data, like the cloud
 * services do. It can be told to fail, transiently or not, and counts its calls. Never used outside tests.
 */
import "server-only";

import { type KeyService, KeyServiceError } from "./common";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type FakeKeyService = KeyService & {
  calls: { encrypt: number; decrypt: number };
  /** The next `count` calls fail with this error. */
  failNext(count: number, transient: boolean): void;
};

/** A fake whose key comes from `seed`, so two fakes with the same seed and id read each other's values. */
export function fakeKeyService(id: string, seed = "core-platform test key service"): FakeKeyService {
  const key = createHash("sha256").update(seed).digest();
  let failures: { count: number; transient: boolean } = { count: 0, transient: false };
  const calls = { encrypt: 0, decrypt: 0 };
  const maybeFail = () => {
    if (failures.count > 0) {
      failures.count--;
      throw new KeyServiceError(
        failures.transient ? "the service is unavailable" : "access denied",
        failures.transient,
      );
    }
  };
  return {
    id,
    calls,
    failNext(count, transient) {
      failures = { count, transient };
    },
    async encrypt(keyRef, plaintext, binding) {
      calls.encrypt++;
      maybeFail();
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(`${keyRef}\n${binding}`));
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { keyRef, ciphertext: new Uint8Array(Buffer.concat([iv, body, cipher.getAuthTag()])) };
    },
    async decrypt(keyRef, ciphertext, binding) {
      calls.decrypt++;
      maybeFail();
      const bytes = Buffer.from(ciphertext);
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(`${keyRef}\n${binding}`));
        decipher.setAuthTag(bytes.subarray(bytes.length - 16));
        return new Uint8Array(
          Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]),
        );
      } catch {
        throw new KeyServiceError("the ciphertext doesn't decrypt with this key and associated data", false);
      }
    },
  };
}
