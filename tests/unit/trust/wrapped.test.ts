/**
 * Wrapped values: their format, their bindings, the framed plaintext, unwrapping with a retry window, and the
 * refusals a misconfigured deployment meets. The key service is the in-process fake.
 */
import { describe, expect, it } from "vitest";

import { fakeKeyService } from "../../../src/server/trust/key-services/fake";
import { environmentKeys, formatKey, KeyUnavailableError, parseKeyring } from "../../../src/server/trust/keys";
import {
  bindings,
  formatWrapped,
  framePlaintext,
  parseWrapped,
  readPlaintext,
  unwrapAll,
  wrapSecret,
} from "../../../src/server/trust/wrapped";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key";

const KEY_REF = "arn:aws:kms:eu-west-1:111122223333:key/0b9d7b9e-0000-4000-8000-000000000001";
const [installation] = parseKeyring(TEST_MASTER_KEY, "test");
const secret = (installation as { key: Uint8Array }).key;

function setup() {
  const service = fakeKeyService("aws-kms");
  const resolve = async (id: string) => {
    if (id !== "aws-kms") throw new Error(`no ${id} in this test`);
    return service;
  };
  return { service, resolve };
}

const wrapInstallation = (resolve: (id: string) => Promise<ReturnType<typeof fakeKeyService>>, version = 1) =>
  wrapSecret(
    { provider: "aws-kms", keyRef: KEY_REF, version, binding: bindings.installation(version), secret },
    resolve,
  );

describe("wrapped values", () => {
  it("format and parse, naming the provider, version and key, with nothing plain in them", async () => {
    const { resolve } = setup();
    const wrapped = await wrapInstallation(resolve);
    expect(wrapped).toMatch(/^cpw1\.aws-kms\.1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(wrapped).not.toContain(formatKey({ version: 1, key: secret }).split(".")[2]);
    const parsed = parseWrapped(wrapped, "test");
    expect(parsed).toMatchObject({ provider: "aws-kms", version: 1, keyRef: KEY_REF });
    expect(formatWrapped(parsed)).toBe(wrapped);
  });

  it("frame the secret with its format and binding, and refuse any other binding or shape", () => {
    const frame = framePlaintext("installation:1", secret);
    expect(readPlaintext(frame, "installation:1", "test")).toEqual(secret);
    expect(() => readPlaintext(frame, "installation:2", "test")).toThrow(
      /wrapped for installation:1, not installation:2/,
    );
    expect(() => readPlaintext(frame.subarray(0, frame.length - 1), "installation:1", "test")).toThrow(
      /isn't a core-platform secret/,
    );
    expect(() =>
      readPlaintext(framePlaintext("installation:1", secret.subarray(0, 16)), "installation:1", "t"),
    ).toThrow(/32-byte/);
  });

  it("unwrap once per value, and a value made for another binding can't be presented as this one", async () => {
    const { service, resolve } = setup();
    const value = parseWrapped(await wrapInstallation(resolve), "test");
    const [out] = await unwrapAll([{ value, binding: bindings.installation(1), label: "test" }], { resolve });
    expect(out).toEqual(secret);
    expect(service.calls.decrypt).toBe(1);
    await expect(
      unwrapAll([{ value, binding: bindings.backendSigning("b1"), label: "CORE_PLATFORM_BACKEND_KEY" }], { resolve }),
    ).rejects.toThrow(KeyUnavailableError);
  });

  it("refuse values that aren't wrapped values, or name a service core-platform doesn't support", () => {
    expect(() => parseWrapped("cpw1.aws-kms.1.abc", "Key 1")).toThrow(/isn't a wrapped value/);
    expect(() => parseWrapped("cpw1.my-hsm.1.YWJj.YWJj", "Key 1")).toThrow(/doesn't support/);
  });

  it("retry transient failures within the window, then refuse naming the service and key", async () => {
    const { service, resolve } = setup();
    const value = parseWrapped(await wrapInstallation(resolve), "test");
    let clock = 0;
    const timing = {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      retryWindowMs: 30_000,
    };
    service.failNext(3, true);
    await expect(
      unwrapAll([{ value, binding: bindings.installation(1), label: "test" }], { resolve, ...timing }),
    ).resolves.toHaveLength(1);
    service.failNext(1000, true);
    clock = 0;
    await expect(
      unwrapAll([{ value, binding: bindings.installation(1), label: "Key 1" }], { resolve, ...timing }),
    ).rejects.toThrow(/Key 1 can't be unwrapped with aws-kms key arn:aws:kms:.* after trying for 30 seconds/);
  });

  it("refuse permanent failures at once", async () => {
    const { service, resolve } = setup();
    const value = parseWrapped(await wrapInstallation(resolve), "test");
    service.failNext(1, false);
    let slept = 0;
    await expect(
      unwrapAll([{ value, binding: bindings.installation(1), label: "Key 1" }], {
        resolve,
        sleep: async () => {
          slept++;
        },
      }),
    ).rejects.toThrow(/access denied/);
    expect(slept).toBe(0);
  });
});

describe("the binding inside the plaintext", () => {
  it("refuses a value moved to another use, even with a key service that has no associated data", async () => {
    // Like Azure's RSA wrapping: the service decrypts whatever it's given, so only core-platform's own check is left.
    const plainService = {
      id: "azure-key-vault",
      encrypt: async (keyRef: string, plaintext: Uint8Array) => ({ keyRef, ciphertext: plaintext }),
      decrypt: async (_keyRef: string, ciphertext: Uint8Array) => ciphertext,
    };
    const resolve = async () => plainService;
    const wrapped = await wrapSecret(
      {
        provider: "azure-key-vault",
        keyRef: "https://v/keys/k/1",
        version: 1,
        binding: bindings.installation(1),
        secret,
      },
      resolve,
    );
    const moved = formatWrapped({ ...parseWrapped(wrapped, "x"), version: 2 });
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: moved }, { resolve }).load()).rejects.toThrow(
      /was wrapped for installation:1, not installation:2/,
    );
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: wrapped }, { resolve }).load()).resolves.toHaveLength(1);
  });

  it("bounds each call by what's left of the window, so a call that never answers can't hold the start", async () => {
    const never = () =>
      new Promise<never>(() => {
        // Never settles, like a call to an endpoint that drops every packet.
      });
    const hanging = { id: "aws-kms", encrypt: never, decrypt: never };
    const { resolve } = setup();
    const value = parseWrapped(await wrapInstallation(resolve), "test");
    const started = Date.now();
    await expect(
      unwrapAll([{ value, binding: bindings.installation(1), label: "Key 1" }], {
        resolve: async () => hanging as never,
        retryWindowMs: 1200,
      }),
    ).rejects.toThrow(/no answer within/);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("the environment's key provider with wrapped keys", () => {
  it("unwraps every version, and reports the key service as the source", async () => {
    const { resolve } = setup();
    const one = await wrapInstallation(resolve, 1);
    const two = await wrapSecret(
      { provider: "aws-kms", keyRef: KEY_REF, version: 2, binding: bindings.installation(2), secret },
      resolve,
    );
    const provider = environmentKeys({ CORE_PLATFORM_MASTER_KEY: `${two},${one}` }, { resolve });
    const keyring = await provider.load();
    expect(keyring.map((key) => key.version)).toEqual([1, 2]);
    expect(keyring[0]?.key).toEqual(secret);
    expect(provider.source?.()).toBe(`aws-kms ${KEY_REF}`);
  });

  it("refuses a keyring that mixes wrapped and plain keys, or repeats a version", async () => {
    const { resolve } = setup();
    const one = await wrapInstallation(resolve, 1);
    await expect(
      environmentKeys({ CORE_PLATFORM_MASTER_KEY: `${one},cpk1.2.${"A".repeat(43)}` }, { resolve }).load(),
    ).rejects.toThrow(/mixes wrapped and plain keys/);
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: `${one},${one}` }, { resolve }).load()).rejects.toThrow(
      /two keys with version 1/,
    );
  });

  it("refuses a wrapped key swapped to another version's place", async () => {
    const { resolve } = setup();
    const one = parseWrapped(await wrapInstallation(resolve, 1), "test");
    const relabelled = formatWrapped({ ...one, version: 2 });
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: relabelled }, { resolve }).load()).rejects.toThrow(
      KeyUnavailableError,
    );
  });

  it("never makes up a development key where it mustn't", async () => {
    await expect(environmentKeys({}, { allowDevelopment: false }).load()).rejects.toThrow(/No installation key/);
  });

  it("keeps reporting plain keys by their setting", async () => {
    const provider = environmentKeys({ CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY });
    await provider.load();
    expect(provider.source?.()).toBe("CORE_PLATFORM_MASTER_KEY");
  });
});
