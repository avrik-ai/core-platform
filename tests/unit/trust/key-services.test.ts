/**
 * The key-service adapters against fakes of their SDKs: what each sends (the key, the plaintext and the binding as
 * associated data), what it returns, and which of the service's failures are retried. Vault's adapter is checked
 * against a fake HTTP API, with each way of signing in. No test here calls a real service.
 */
import { describe, expect, it } from "vitest";

import { type AwsKmsClient, awsKms } from "../../../src/server/trust/key-services/aws-kms";
import { type AzureCryptographyClient, azureKeyVault } from "../../../src/server/trust/key-services/azure-key-vault";
import { KeyServiceError, loadOptional } from "../../../src/server/trust/key-services/common";
import { type GcpKmsClient, gcpKms } from "../../../src/server/trust/key-services/gcp-kms";
import { loadKeyService } from "../../../src/server/trust/key-services/index";
import { type VaultHttp, vaultTransit } from "../../../src/server/trust/key-services/vault-transit";
import { createTrustRuntime } from "../../../src/server/trust/runtime";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const plaintext = new Uint8Array([1, 2, 3]);

async function failureOf(promise: Promise<unknown>): Promise<KeyServiceError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(KeyServiceError);
  return error as KeyServiceError;
}

describe("AWS KMS", () => {
  it("sends the binding as the encryption context, and records the key's ARN", async () => {
    const sent: unknown[] = [];
    const client: AwsKmsClient = {
      encrypt: async (input) => {
        sent.push(input);
        return { CiphertextBlob: new Uint8Array([9]), KeyId: "arn:aws:kms:eu-west-1:1:key/k" };
      },
      decrypt: async (input) => {
        sent.push(input);
        return { Plaintext: plaintext };
      },
    };
    const service = await awsKms({ client: () => client });
    const wrapped = await service.encrypt("alias/core-platform", plaintext, "installation:1");
    expect(wrapped.keyRef).toBe("arn:aws:kms:eu-west-1:1:key/k");
    expect(await service.decrypt(wrapped.keyRef, wrapped.ciphertext, "installation:1")).toEqual(plaintext);
    expect(sent).toEqual([
      { KeyId: "alias/core-platform", Plaintext: plaintext, EncryptionContext: { "core-platform": "installation:1" } },
      {
        KeyId: "arn:aws:kms:eu-west-1:1:key/k",
        CiphertextBlob: new Uint8Array([9]),
        EncryptionContext: { "core-platform": "installation:1" },
      },
    ]);
  });

  it("retries throttling, server errors and no answer, and not refusals", async () => {
    const failing = (error: object) =>
      awsKms({
        client: () => ({
          encrypt: async () => Promise.reject(error),
          decrypt: async () => Promise.reject(error),
        }),
      });
    const cases: [object, boolean][] = [
      [{ name: "ThrottlingException", $metadata: { httpStatusCode: 400 } }, true],
      [{ name: "KeyUnavailableException", $metadata: { httpStatusCode: 500 } }, true],
      [{ name: "ThrottlingException", $metadata: { httpStatusCode: 429 } }, true],
      [{ name: "KMSInternalException", $metadata: { httpStatusCode: 500 } }, true],
      [{ name: "TimeoutError" }, true],
      [{ name: "AccessDeniedException", $metadata: { httpStatusCode: 400 } }, false],
      [{ name: "InvalidCiphertextException", $metadata: { httpStatusCode: 400 } }, false],
      [{ name: "CredentialsProviderError" }, true],
    ];
    for (const [error, transient] of cases) {
      const service = await failing(error);
      expect((await failureOf(service.decrypt("k", plaintext, "b"))).transient, JSON.stringify(error)).toBe(transient);
    }
  });
});

describe("Google Cloud KMS", () => {
  it("sends the binding as additional authenticated data", async () => {
    const requests: unknown[] = [];
    const client: GcpKmsClient = {
      encrypt: async (request) => {
        requests.push(request);
        return [{ ciphertext: Buffer.from([7]).toString("base64") }];
      },
      decrypt: async (request) => {
        requests.push(request);
        return [{ plaintext }];
      },
    };
    const service = await gcpKms({ client });
    const name = "projects/p/locations/global/keyRings/r/cryptoKeys/k";
    const wrapped = await service.encrypt(name, plaintext, "backend:b1:signing");
    expect(wrapped).toEqual({ keyRef: name, ciphertext: new Uint8Array([7]) });
    expect(await service.decrypt(name, wrapped.ciphertext, "backend:b1:signing")).toEqual(plaintext);
    expect(requests).toEqual([
      { name, plaintext, additionalAuthenticatedData: Buffer.from("backend:b1:signing") },
      { name, ciphertext: new Uint8Array([7]), additionalAuthenticatedData: Buffer.from("backend:b1:signing") },
    ]);
  });

  it("retries UNAVAILABLE and DEADLINE_EXCEEDED, not PERMISSION_DENIED or INVALID_ARGUMENT", async () => {
    for (const [code, transient] of [
      [14, true],
      [4, true],
      [7, false],
      [3, false],
    ] as const) {
      const fail = async () => Promise.reject(Object.assign(new Error(`code ${code}`), { code }));
      const service = await gcpKms({ client: { encrypt: fail, decrypt: fail } as unknown as GcpKmsClient });
      expect((await failureOf(service.decrypt("k", plaintext, "b"))).transient).toBe(transient);
    }
  });
});

describe("Azure Key Vault", () => {
  it("wraps with RSA-OAEP-256 and records the versioned key URL", async () => {
    const calls: string[] = [];
    const client: AzureCryptographyClient = {
      wrapKey: async (algorithm, key) => {
        calls.push(`wrap ${algorithm} ${key.length}`);
        return { result: new Uint8Array([5]), keyID: "https://v.vault.azure.net/keys/k/abc123" };
      },
      unwrapKey: async (algorithm) => {
        calls.push(`unwrap ${algorithm}`);
        return { result: plaintext };
      },
    };
    const used: string[] = [];
    const service = await azureKeyVault({
      client: (keyRef) => {
        used.push(keyRef);
        return client;
      },
    });
    const wrapped = await service.encrypt("https://v.vault.azure.net/keys/k", plaintext, "installation:1");
    expect(wrapped.keyRef).toBe("https://v.vault.azure.net/keys/k/abc123");
    expect(await service.decrypt(wrapped.keyRef, wrapped.ciphertext, "installation:1")).toEqual(plaintext);
    expect(calls).toEqual(["wrap RSA-OAEP-256 3", "unwrap RSA-OAEP-256"]);
    expect(used).toEqual(["https://v.vault.azure.net/keys/k", "https://v.vault.azure.net/keys/k/abc123"]);
  });

  it("retries 429, 5xx and credentials not available yet, not 403", async () => {
    for (const [error, transient] of [
      [{ statusCode: 429 }, true],
      [{ statusCode: 503 }, true],
      [{ statusCode: 403 }, false],
      [{ name: "CredentialUnavailableError" }, true],
      [{ name: "AuthenticationRequiredError" }, false],
    ] as const) {
      const fail = async () => Promise.reject(Object.assign(new Error("failed"), error));
      const service = await azureKeyVault({ client: () => ({ wrapKey: fail, unwrapKey: fail }) });
      expect((await failureOf(service.decrypt("k", plaintext, "b"))).transient).toBe(transient);
    }
  });
});

describe("Vault Transit", () => {
  function fakeVault(options: { status?: number } = {}) {
    const requests: { path: string; body: unknown; headers: Record<string, string> }[] = [];
    const http: VaultHttp = async (_method, path, body, headers) => {
      requests.push({ path, body, headers });
      if (options.status) return { status: options.status, body: { errors: ["permission denied"] } };
      if (path.startsWith("auth/")) return { status: 200, body: { auth: { client_token: "signed-in" } } };
      if (path.includes("/encrypt/")) return { status: 200, body: { data: { ciphertext: "vault:v1:abc" } } };
      return { status: 200, body: { data: { plaintext: Buffer.from(plaintext).toString("base64") } } };
    };
    return { http, requests };
  }

  it("encrypts with the binding as associated data, using a token", async () => {
    const { http, requests } = fakeVault();
    const service = vaultTransit({ VAULT_TOKEN: "root", VAULT_NAMESPACE: "team" }, { http });
    const wrapped = await service.encrypt("transit/core-platform", plaintext, "installation:1");
    expect(Buffer.from(wrapped.ciphertext).toString()).toBe("vault:v1:abc");
    expect(await service.decrypt("transit/core-platform", wrapped.ciphertext, "installation:1")).toEqual(plaintext);
    expect(requests[0]).toEqual({
      path: "transit/encrypt/core-platform",
      body: { plaintext: "AQID", associated_data: Buffer.from("installation:1").toString("base64") },
      headers: { "x-vault-namespace": "team", "x-vault-token": "root" },
    });
    expect(requests[1]?.body).toEqual({
      ciphertext: "vault:v1:abc",
      associated_data: Buffer.from("installation:1").toString("base64"),
    });
  });

  it("signs in with AppRole, or with the pod's Kubernetes token, once", async () => {
    const approle = fakeVault();
    const withRole = vaultTransit({ VAULT_ROLE_ID: "role", VAULT_SECRET_ID: "secret" }, { http: approle.http });
    await withRole.decrypt("kv/transit/k", new Uint8Array(Buffer.from("vault:v1:abc")), "b");
    await withRole.decrypt("kv/transit/k", new Uint8Array(Buffer.from("vault:v1:abc")), "b");
    expect(approle.requests.map((request) => request.path)).toEqual([
      "auth/approle/login",
      "kv/transit/decrypt/k",
      "kv/transit/decrypt/k",
    ]);
    expect(approle.requests[0]?.body).toEqual({ role_id: "role", secret_id: "secret" });
    expect(approle.requests[1]?.headers["x-vault-token"]).toBe("signed-in");

    const dir = mkdtempSync(join(tmpdir(), "vault-k8s-"));
    writeFileSync(join(dir, "token"), "service-account-jwt\n");
    const k8s = fakeVault();
    const withPod = vaultTransit(
      { VAULT_K8S_ROLE: "core-platform", VAULT_K8S_TOKEN_FILE: join(dir, "token"), VAULT_K8S_MOUNT: "k8s" },
      { http: k8s.http },
    );
    await withPod.decrypt("transit/k", new Uint8Array(Buffer.from("vault:v1:abc")), "b");
    expect(k8s.requests[0]).toMatchObject({
      path: "auth/k8s/login",
      body: { role: "core-platform", jwt: "service-account-jwt" },
    });
  });

  it("refuses with no way to sign in, a key that isn't <mount>/<name>, or a refusal; retries a sealed Vault", async () => {
    expect((await failureOf(vaultTransit({}, fakeVault()).decrypt("transit/k", plaintext, "b"))).message).toMatch(
      /No way to sign in to Vault/,
    );
    await expect(vaultTransit({ VAULT_TOKEN: "t" }, fakeVault()).decrypt("k", plaintext, "b")).rejects.toThrow(
      /<mount>\/<key name>/,
    );
    const denied = await failureOf(
      vaultTransit({ VAULT_TOKEN: "t" }, fakeVault({ status: 403 })).decrypt("transit/k", plaintext, "b"),
    );
    expect(denied).toMatchObject({ transient: false, message: "Vault: permission denied" });
    const sealed = await failureOf(
      vaultTransit({ VAULT_TOKEN: "t" }, fakeVault({ status: 503 })).decrypt("transit/k", plaintext, "b"),
    );
    expect(sealed.transient).toBe(true);
    const unreachable = vaultTransit(
      { VAULT_TOKEN: "t" },
      { http: async () => Promise.reject(new Error("connect ECONNREFUSED")) },
    );
    expect((await failureOf(unreachable.decrypt("transit/k", plaintext, "b"))).transient).toBe(true);
  });
});

describe("the key-service registry", () => {
  it("refuses a name it doesn't know, and a service it can't configure, without retrying", async () => {
    expect((await failureOf(loadKeyService("my-hsm", {}))).message).toMatch(
      /isn't a key service core-platform supports/,
    );
    const error = await failureOf(loadKeyService("vault-transit", {}));
    expect(error).toMatchObject({ transient: false, message: "VAULT_ADDR isn't set" });
  });
});

describe("optional SDKs", () => {
  it("name the package to install when it's missing, as a failure that isn't retried", async () => {
    const error = await failureOf(loadOptional("@core-platform-test/not-installed", "pnpm add something"));
    expect(error.message).toBe(
      "@core-platform-test/not-installed isn't installed. Install it with `pnpm add something`",
    );
    expect(error.transient).toBe(false);
  });
});

describe("a key provider in code", () => {
  it("is used instead of the environment's settings", async () => {
    const runtime = createTrustRuntime({
      keys: { id: "my-secrets", load: async () => [{ version: 1, key: new Uint8Array(32).fill(7) }] },
    });
    expect((await runtime.keys()).current.key[0]).toBe(7);
    expect(runtime.provider.id).toBe("my-secrets");
  });
});
