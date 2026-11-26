/**
 * Cloud key services against local stand-ins: Moto's KMS server for AWS KMS, and Vault's dev server for Transit. For
 * each, the installation key is wrapped with the CLI, the trust runtime starts on the wrapped value alone, and the
 * installation's protection checks pass, with nothing in the database changed. A value wrapped for another binding,
 * a key the service refuses and a service that can't be reached all refuse to start. No test calls a real cloud.
 */
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { awsKms } from "../../../src/server/trust/key-services/aws-kms.ts";
import type { KeyService } from "../../../src/server/trust/key-services/common.ts";
import { vaultTransit } from "../../../src/server/trust/key-services/vault-transit.ts";
import { environmentKeys, KeyUnavailableError } from "../../../src/server/trust/keys.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { formatWrapped, parseWrapped } from "../../../src/server/trust/wrapped.ts";
import { runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MOTO_IMAGE = "motoserver/moto:5.1.18";
const VAULT_IMAGE = "hashicorp/vault:1.21";
const VAULT_TOKEN = "core-platform-test-root";

function capture() {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, log: (line: string) => lines.push(line), error: (line: string) => errors.push(line) };
}

type Provider = { id: string; keyRef: string; service: () => Promise<KeyService> };

describe("cloud key services", () => {
  const database = migratedDatabase();
  let moto: StartedTestContainer;
  let vault: StartedTestContainer;
  let awsEnv: Record<string, string>;
  let vaultEnv: Record<string, string>;
  const providers: Provider[] = [];

  beforeAll(async () => {
    [moto, vault] = await Promise.all([
      new GenericContainer(MOTO_IMAGE)
        .withExposedPorts(5000)
        .withWaitStrategy(Wait.forHttp("/moto-api/", 5000))
        .start(),
      new GenericContainer(VAULT_IMAGE)
        .withEnvironment({ VAULT_DEV_ROOT_TOKEN_ID: VAULT_TOKEN })
        .withAddedCapabilities("IPC_LOCK")
        .withExposedPorts(8200)
        .withWaitStrategy(Wait.forHttp("/v1/sys/health", 8200))
        .start(),
    ]);
    awsEnv = {
      AWS_ENDPOINT_URL_KMS: `http://${moto.getHost()}:${moto.getMappedPort(5000)}`,
      AWS_REGION: "eu-west-1",
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
    };
    // The AWS SDK reads its settings from the process's environment.
    Object.assign(process.env, awsEnv);
    vaultEnv = { VAULT_ADDR: `http://${vault.getHost()}:${vault.getMappedPort(8200)}`, VAULT_TOKEN };

    const { KMSClient, CreateKeyCommand } = await import("@aws-sdk/client-kms");
    const created = await new KMSClient({}).send(new CreateKeyCommand({ Description: "core-platform test" }));
    const keyArn = created.KeyMetadata?.Arn as string;

    const vaultApi = async (path: string, body: unknown) => {
      const response = await fetch(`${vaultEnv.VAULT_ADDR}/v1/${path}`, {
        method: "POST",
        headers: { "x-vault-token": VAULT_TOKEN },
        body: JSON.stringify(body),
      });
      expect(response.ok, `${path}: ${await response.clone().text()}`).toBe(true);
    };
    await vaultApi("sys/mounts/transit", { type: "transit" });
    await vaultApi("transit/keys/core-platform", { type: "aes256-gcm96" });

    providers.push(
      { id: "aws-kms", keyRef: keyArn, service: () => awsKms() },
      { id: "vault-transit", keyRef: "transit/core-platform", service: async () => vaultTransit(vaultEnv) },
    );
  }, 180_000);

  afterAll(async () => {
    await Promise.all([moto?.stop(), vault?.stop()]);
  });

  const resolverFor = (provider: Provider) => async (id: string) => {
    if (id !== provider.id) throw new Error(`no ${id} here`);
    return provider.service();
  };

  it("wrap the installation key, and the installation runs on the wrapped value alone", async () => {
    for (const provider of providers) {
      const resolve = resolverFor(provider);
      const out = join(mkdtempSync(join(tmpdir(), "cp-wrap-")), "master.key.wrapped");
      const wrap = { ...capture(), runtime: testTrust, keyServices: resolve };
      expect(
        await runTrustCommand(
          { command: "wrap", out, keyService: { provider: provider.id, keyRef: provider.keyRef } },
          wrap,
        ),
        wrap.errors.join("\n"),
      ).toBe(0);
      const text = readFileSync(out, "utf8");
      expect(text).toMatch(new RegExp(`^cpw1\\.${provider.id}\\.1\\.`));
      expect(text).not.toContain("cpk1");

      const before = await database().query("select id, seal from core_platform.users order by id");
      const runtime = createTrustRuntime({
        keys: environmentKeys({ CORE_PLATFORM_MASTER_KEY_FILE: out }, { resolve }),
      });
      const status = { ...capture(), runtime, db: database().db as never };
      expect(
        await runTrustCommand({ command: "status", databaseUrl: database().url }, status),
        status.errors.join(),
      ).toBe(0);
      expect(status.lines).toContain(`Key source: ${provider.id} ${parseWrapped(text.trim(), "x").keyRef}`);
      const verify = { ...capture(), runtime, db: database().db as never };
      expect(
        await runTrustCommand({ command: "verify", databaseUrl: database().url }, verify),
        verify.errors.join(),
      ).toBe(0);
      expect(await database().query("select id, seal from core_platform.users order by id")).toEqual(before);
    }
  });

  it("refuse a value wrapped for another key version, which the service's associated data catches", async () => {
    for (const provider of providers) {
      const resolve = resolverFor(provider);
      const out = join(mkdtempSync(join(tmpdir(), "cp-wrap-")), "k");
      await runTrustCommand(
        { command: "wrap", out, keyService: { provider: provider.id, keyRef: provider.keyRef } },
        { ...capture(), runtime: testTrust, keyServices: resolve },
      );
      const moved = formatWrapped({ ...parseWrapped(readFileSync(out, "utf8").trim(), "x"), version: 2 });
      await expect(
        environmentKeys({ CORE_PLATFORM_MASTER_KEY: moved }, { resolve }).load(),
        provider.id,
      ).rejects.toThrow(KeyUnavailableError);
    }
  });

  it("refuse to start when the key service refuses, or can't be reached within the retry window", async () => {
    const vaultProvider = providers.find((provider) => provider.id === "vault-transit") as Provider;
    const out = join(mkdtempSync(join(tmpdir(), "cp-wrap-")), "k");
    await runTrustCommand(
      { command: "wrap", out, keyService: { provider: vaultProvider.id, keyRef: vaultProvider.keyRef } },
      { ...capture(), runtime: testTrust, keyServices: resolverFor(vaultProvider) },
    );
    const value = readFileSync(out, "utf8").trim();
    const refused = environmentKeys(
      { CORE_PLATFORM_MASTER_KEY: value },
      { resolve: async () => vaultTransit({ ...vaultEnv, VAULT_TOKEN: "not-a-token" }) },
    );
    await expect(refused.load()).rejects.toThrow(/can't be unwrapped with vault-transit key transit\/core-platform/);

    const unreachable = environmentKeys(
      { CORE_PLATFORM_MASTER_KEY: value },
      { resolve: async () => vaultTransit({ VAULT_ADDR: "http://127.0.0.1:9", VAULT_TOKEN }), retryWindowMs: 1500 },
    );
    await expect(unreachable.load()).rejects.toThrow(/after trying for \d+ seconds: Vault can't be reached/);
  });
});
