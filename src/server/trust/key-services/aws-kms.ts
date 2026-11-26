/**
 * AWS KMS: `Encrypt` and `Decrypt` with a symmetric key, the binding as the encryption context
 * `{ "core-platform": <binding> }`, so IAM policies can limit a role to its own bindings
 * (`kms:EncryptionContext:core-platform`). Credentials and endpoints come from the SDK's default chain, including
 * `AWS_ENDPOINT_URL_KMS`. The region is the key ARN's, or the SDK's default for a bare key id or alias.
 */
import "server-only";

import { type KeyService, KeyServiceError, loadOptional, transientStatus } from "./common";

/** The parts of the SDK this uses, so tests can pass a fake. */
export type AwsKmsClient = {
  encrypt(input: {
    KeyId: string;
    Plaintext: Uint8Array;
    EncryptionContext: Record<string, string>;
  }): Promise<{ CiphertextBlob?: Uint8Array; KeyId?: string }>;
  decrypt(input: {
    KeyId: string;
    CiphertextBlob: Uint8Array;
    EncryptionContext: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array }>;
};

type Sdk = {
  KMSClient: new (config: {
    region?: string;
    requestHandler?: { connectionTimeout: number; requestTimeout: number };
  }) => { send(command: unknown): Promise<unknown> };
  EncryptCommand: new (input: unknown) => unknown;
  DecryptCommand: new (input: unknown) => unknown;
};

const PERMANENT = new Set([
  "AccessDeniedException",
  "DisabledException",
  "IncorrectKeyException",
  "InvalidCiphertextException",
  "InvalidKeyUsageException",
  "KMSInvalidStateException",
  "NotFoundException",
  "UnrecognizedClientException",
  "ValidationException",
]);

/** KMS's own transient errors, some of which it answers with HTTP 400. */
const TRANSIENT = new Set([
  "ThrottlingException",
  "KMSInternalException",
  "DependencyTimeoutException",
  "KeyUnavailableException",
  "LimitExceededException",
]);

function regionOf(keyRef: string): string | undefined {
  return /^arn:aws[a-z-]*:kms:([a-z0-9-]+):/.exec(keyRef)?.[1];
}

async function sdkClient(): Promise<(keyRef: string) => AwsKmsClient> {
  const sdk = await loadOptional<Sdk>("@aws-sdk/client-kms", "pnpm add @aws-sdk/client-kms");
  const clients = new Map<string, InstanceType<Sdk["KMSClient"]>>();
  return (keyRef) => {
    const region = regionOf(keyRef);
    const id = region ?? "";
    let client = clients.get(id);
    if (!client) {
      // Bounded, so a key service that never answers fails within the startup window rather than the OS's.
      const requestHandler = { connectionTimeout: 5000, requestTimeout: 10_000 };
      client = new sdk.KMSClient(region ? { region, requestHandler } : { requestHandler });
      clients.set(id, client);
    }
    const kms = client;
    return {
      encrypt: (input) => kms.send(new sdk.EncryptCommand(input)) as ReturnType<AwsKmsClient["encrypt"]>,
      decrypt: (input) => kms.send(new sdk.DecryptCommand(input)) as ReturnType<AwsKmsClient["decrypt"]>,
    };
  };
}

function failure(error: unknown): KeyServiceError {
  const named = error as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = named.name ?? "Error";
  const transient = TRANSIENT.has(name) || (!PERMANENT.has(name) && transientStatus(named.$metadata?.httpStatusCode));
  return new KeyServiceError(`${name}: ${named.message ?? String(error)}`, transient, { cause: error });
}

export async function awsKms(options: { client?: (keyRef: string) => AwsKmsClient } = {}): Promise<KeyService> {
  const clientFor = options.client ?? (await sdkClient());
  return {
    id: "aws-kms",
    async encrypt(keyRef, plaintext, binding) {
      try {
        const result = await clientFor(keyRef).encrypt({
          KeyId: keyRef,
          Plaintext: plaintext,
          EncryptionContext: { "core-platform": binding },
        });
        if (!result.CiphertextBlob) throw new KeyServiceError("KMS returned no ciphertext", false);
        // The key's ARN, so the value names the key itself rather than an alias that might later point elsewhere.
        return { keyRef: result.KeyId ?? keyRef, ciphertext: result.CiphertextBlob };
      } catch (error) {
        throw error instanceof KeyServiceError ? error : failure(error);
      }
    },
    async decrypt(keyRef, ciphertext, binding) {
      try {
        const result = await clientFor(keyRef).decrypt({
          KeyId: keyRef,
          CiphertextBlob: ciphertext,
          EncryptionContext: { "core-platform": binding },
        });
        if (!result.Plaintext) throw new KeyServiceError("KMS returned no plaintext", false);
        return result.Plaintext;
      } catch (error) {
        throw error instanceof KeyServiceError ? error : failure(error);
      }
    },
  };
}
