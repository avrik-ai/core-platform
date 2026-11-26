/**
 * Cloud key services against local stand-ins: Moto's KMS server for AWS KMS, and Vault's dev server for Transit. For
 * each, the installation key is wrapped with the CLI, the trust runtime starts on the wrapped value alone, and the
 * installation's protection checks pass, with nothing in the database changed. A value wrapped for another binding,
 * a key the service refuses and a service that can't be reached all refuse to start. No test calls a real cloud.
 */
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verifyAuditLog } from "../../../src/server/audit/segments.ts";
import { trustedDatabase } from "../../../src/server/trust/database.ts";
import { awsKms } from "../../../src/server/trust/key-services/aws-kms.ts";
import type { KeyService } from "../../../src/server/trust/key-services/common.ts";
import { vaultTransit } from "../../../src/server/trust/key-services/vault-transit.ts";
import {
  derive,
  environmentKeys,
  formatKey,
  generateInstallationKey,
  KeyUnavailableError,
  parseKeyring,
} from "../../../src/server/trust/keys.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { bindings, formatWrapped, framePlaintext, parseWrapped } from "../../../src/server/trust/wrapped.ts";
import { runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key.ts";
import { migratedDatabase, PLATFORM_TABLES, testTrust } from "../helpers.ts";
import { GO_DIR, hasGo, hasUv, PYTHON_DIR } from "../python.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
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

  /** Registers a backend with its secrets wrapped by `provider`, and returns its settings. */
  async function wrappedBackend(provider: Provider, name: string): Promise<Record<string, string>> {
    const context = {
      ...capture(),
      runtime: testTrust,
      db: database().db as never,
      keyServices: resolverFor(provider),
    };
    const code = await runTrustCommand(
      {
        command: "backend",
        action: "add",
        databaseUrl: database().url,
        name,
        by: "key-service test",
        keyService: { provider: provider.id, keyRef: provider.keyRef },
      },
      context,
    );
    expect(code, context.errors.join("\n")).toBe(0);
    const settings = Object.fromEntries(
      context.lines
        .filter((line) => line.startsWith("CORE_PLATFORM_"))
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    expect(settings.CORE_PLATFORM_BACKEND_KEY).toMatch(new RegExp(`^cpw1\\.${provider.id}\\.0\\.`));
    expect(settings.CORE_PLATFORM_BUNDLE_KEY).toMatch(new RegExp(`^cpw1\\.${provider.id}\\.1\\.`));
    return settings;
  }

  const [testKey] = parseKeyring(TEST_MASTER_KEY, "test");
  const bundleKey = derive(testKey as never, "bundle-read").toString("base64url");
  const publicKeyOf = async (id: string) => {
    const [row] = await database().query<{ public_key: string }>(
      "select public_key from core_platform.backend_identities where id = $1",
      [id],
    );
    return row?.public_key.slice("cpb1.".length);
  };
  const PYTHON = `
import base64, json
from avrik_core_platform import trust
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
s = trust.env_secrets()
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
print(json.dumps({"public": b64(s.signing_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)),
                  "bundles": {str(v): b64(k) for v, k in s.bundle_keys.items()}}))
`;

  it.skipIf(!hasUv)("give Python backends wrapped secrets, which they unwrap themselves", async () => {
    execFileSync("uv", ["sync", "--locked", "--quiet"], { cwd: PYTHON_DIR, stdio: "inherit" });
    for (const provider of providers) {
      const settings = await wrappedBackend(provider, `python ${provider.id}`);
      const env = { ...process.env, ...settings, ...(provider.id === "aws-kms" ? awsEnv : vaultEnv) };
      const run = (extra: Record<string, string> = {}) =>
        spawnSync(`${PYTHON_DIR}/.venv/bin/python`, ["-c", PYTHON], {
          cwd: PYTHON_DIR,
          env: { ...env, ...extra },
          encoding: "utf8",
        });
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        public: await publicKeyOf(settings.CORE_PLATFORM_BACKEND_ID as string),
        bundles: { "1": bundleKey },
      });
      // Another backend's id: every value was bound to this one, so nothing unwraps.
      const other = run({ CORE_PLATFORM_BACKEND_ID: "01950000-0000-7000-8000-00000000ffff" });
      expect(other.status).not.toBe(0);
      expect(other.stderr).toMatch(/KeyUnavailableError/);
    }
  });

  it.skipIf(!hasGo)(
    "give Go backends wrapped secrets, which they unwrap themselves",
    async () => {
      const vaultProvider = providers.find((provider) => provider.id === "vault-transit") as Provider;
      const settings = await wrappedBackend(vaultProvider, "go vault");
      const result = spawnSync("go", ["run", "./trust/internal/unwrapcheck"], {
        cwd: GO_DIR,
        env: { ...process.env, ...settings, ...vaultEnv },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        public: await publicKeyOf(settings.CORE_PLATFORM_BACKEND_ID as string),
        bundles: { "1": bundleKey },
      });

      // The AWS module, against the local KMS server, unwraps what the console wrapped for a backend.
      const awsProvider = providers.find((provider) => provider.id === "aws-kms") as Provider;
      const aws = await wrappedBackend(awsProvider, "go aws");
      const value = parseWrapped(aws.CORE_PLATFORM_BUNDLE_KEY as string, "bundle");
      const binding = bindings.backendBundle(aws.CORE_PLATFORM_BACKEND_ID as string, 1);
      const test = spawnSync("go", ["test", "-run", "TestAgainstALocalKMS", "-count=1", "-v", "./..."], {
        cwd: `${GO_DIR}/keyservice/awskms`,
        env: {
          ...process.env,
          ...awsEnv,
          CORE_PLATFORM_TEST_KMS_KEY: value.keyRef,
          CORE_PLATFORM_TEST_KMS_CIPHERTEXT: Buffer.from(value.ciphertext).toString("base64url"),
          CORE_PLATFORM_TEST_KMS_BINDING: binding,
          CORE_PLATFORM_TEST_KMS_PLAINTEXT: framePlaintext(binding, Buffer.from(bundleKey, "base64url")).toString(
            "base64url",
          ),
        },
        encoding: "utf8",
      });
      expect(test.status, test.stdout + test.stderr).toBe(0);
      expect(test.stdout).toMatch(/--- PASS: TestAgainstALocalKMS/);
    },
    180_000,
  );

  it("move an installation from a file key to a key service, to another, and back, changing no row", async () => {
    const aws = providers.find((provider) => provider.id === "aws-kms") as Provider;
    const vaultProvider = providers.find((provider) => provider.id === "vault-transit") as Provider;
    const resolve = async (id: string) => (id === "aws-kms" ? aws.service() : vaultProvider.service());
    // A backend, so its secrets are rewrapped too, and a keyring in the middle of a rotation, with two versions.
    await wrappedBackend(aws, "moving backend");
    const rotating = `${TEST_MASTER_KEY}\n${formatKey(generateInstallationKey(2))}`;
    const snapshot = async () => {
      const rows: Record<string, unknown[]> = {};
      for (const table of PLATFORM_TABLES) {
        rows[table] = await database().query(`select * from core_platform.${table} order by 1`);
      }
      return rows;
    };
    const before = await snapshot();
    const dir = mkdtempSync(join(tmpdir(), "cp-move-"));
    const runtimeOf = (env: Record<string, string>) => createTrustRuntime({ keys: environmentKeys(env, { resolve }) });
    const check = async (runtime: ReturnType<typeof createTrustRuntime>, source: RegExp) => {
      const status = { ...capture(), runtime, db: database().db as never };
      expect(
        await runTrustCommand({ command: "status", databaseUrl: database().url }, status),
        status.errors.join(),
      ).toBe(0);
      expect(status.lines.find((line) => line.startsWith("Key source:"))).toMatch(source);
      const verify = { ...capture(), runtime, db: database().db as never };
      expect(
        await runTrustCommand({ command: "verify", databaseUrl: database().url }, verify),
        verify.errors.join(),
      ).toBe(0);
      const db = trustedDatabase(database().db as never, runtime);
      expect((await verifyAuditLog(db, await runtime.keys())).problems).toEqual([]);
      expect((await runtime.keys()).keyring.map((key) => key.version)).toEqual([1, 2]);
    };
    const wrapTo = async (runtime: ReturnType<typeof createTrustRuntime>, provider: Provider, out: string) => {
      const context = { ...capture(), runtime, db: database().db as never, keyServices: resolve };
      const code = await runTrustCommand(
        {
          command: "wrap",
          out,
          keyService: { provider: provider.id, keyRef: provider.keyRef },
          databaseUrl: database().url,
        },
        context,
      );
      expect(code, context.errors.join()).toBe(0);
      // Every registered backend's bundle keys come out rewrapped, with the command for its signing key.
      expect(context.lines.join("\n")).toMatch(
        new RegExp(`moving backend:\\nCORE_PLATFORM_BUNDLE_KEY=cpw1\\.${provider.id}\\.2\\.`),
      );
      expect(context.lines.join("\n")).toMatch(/trust backend secrets "moving backend" .*--backend-key -/);
    };

    const plain = runtimeOf({ CORE_PLATFORM_MASTER_KEY: rotating });
    await wrapTo(plain, aws, join(dir, "aws"));
    const onAws = runtimeOf({ CORE_PLATFORM_MASTER_KEY_FILE: join(dir, "aws") });
    await check(onAws, /^Key source: aws-kms arn:aws:kms:/);

    await wrapTo(onAws, vaultProvider, join(dir, "vault"));
    const onVault = runtimeOf({ CORE_PLATFORM_MASTER_KEY_FILE: join(dir, "vault") });
    await check(onVault, /^Key source: vault-transit transit\/core-platform$/);

    const unwrap = { ...capture(), runtime: onVault };
    expect(await runTrustCommand({ command: "unwrap", out: join(dir, "plain") }, unwrap), unwrap.errors.join()).toBe(0);
    expect(statSync(join(dir, "plain")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "plain"), "utf8").trim().split("\n")).toEqual(rotating.split("\n"));
    const again = { ...capture(), runtime: onVault };
    expect(await runTrustCommand({ command: "unwrap", out: join(dir, "plain") }, again)).toBe(6);
    await check(runtimeOf({ CORE_PLATFORM_MASTER_KEY_FILE: join(dir, "plain") }), /^Key source: file /);

    expect(await snapshot()).toEqual(before);
  }, 120_000);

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
