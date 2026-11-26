/**
 * Azure Key Vault: `wrapKey` and `unwrapKey` with an RSA key and RSA-OAEP-256, the key named by its URL
 * (`https://<vault>.vault.azure.net/keys/<name>[/<version>]`). Wrapping records the versioned URL, so unwrapping
 * uses the key version that wrapped it. RSA-OAEP has no associated data, so the binding is checked only inside the
 * framed plaintext. Credentials come from DefaultAzureCredential.
 */
import "server-only";

import { type KeyService, KeyServiceError, loadOptional, transientStatus } from "./common";

/** The parts of the SDK this uses, so tests can pass a fake. */
export type AzureCryptographyClient = {
  wrapKey(algorithm: "RSA-OAEP-256", key: Uint8Array): Promise<{ result: Uint8Array; keyID?: string }>;
  unwrapKey(algorithm: "RSA-OAEP-256", encryptedKey: Uint8Array): Promise<{ result: Uint8Array }>;
};

type KeysSdk = { CryptographyClient: new (keyId: string, credential: unknown) => AzureCryptographyClient };
type IdentitySdk = { DefaultAzureCredential: new () => unknown };

const PERMANENT_NAMES = new Set(["CredentialUnavailableError", "AuthenticationRequiredError"]);

function failure(error: unknown): KeyServiceError {
  const rest = error as { name?: string; statusCode?: number; message?: string };
  const transient = !PERMANENT_NAMES.has(rest.name ?? "") && transientStatus(rest.statusCode);
  return new KeyServiceError(rest.message ?? String(error), transient, { cause: error });
}

async function sdkClient(): Promise<(keyRef: string) => AzureCryptographyClient> {
  const keys = await loadOptional<KeysSdk>("@azure/keyvault-keys", "pnpm add @azure/keyvault-keys @azure/identity");
  const identity = await loadOptional<IdentitySdk>("@azure/identity", "pnpm add @azure/identity");
  const credential = new identity.DefaultAzureCredential();
  const clients = new Map<string, AzureCryptographyClient>();
  return (keyRef) => {
    let client = clients.get(keyRef);
    if (!client) {
      client = new keys.CryptographyClient(keyRef, credential);
      clients.set(keyRef, client);
    }
    return client;
  };
}

export async function azureKeyVault(
  options: { client?: (keyRef: string) => AzureCryptographyClient } = {},
): Promise<KeyService> {
  const clientFor = options.client ?? (await sdkClient());
  return {
    id: "azure-key-vault",
    async encrypt(keyRef, plaintext) {
      try {
        const result = await clientFor(keyRef).wrapKey("RSA-OAEP-256", plaintext);
        return { keyRef: result.keyID ?? keyRef, ciphertext: result.result };
      } catch (error) {
        throw failure(error);
      }
    },
    async decrypt(keyRef, ciphertext) {
      try {
        return (await clientFor(keyRef).unwrapKey("RSA-OAEP-256", ciphertext)).result;
      } catch (error) {
        throw failure(error);
      }
    },
  };
}
