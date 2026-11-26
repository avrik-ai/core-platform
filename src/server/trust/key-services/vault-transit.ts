/**
 * HashiCorp Vault's Transit engine, over its HTTP API, so it needs no SDK. The key is `<mount>/<key name>`, such as
 * `transit/core-platform`; an AEAD key type (`aes256-gcm96`, the default) takes the binding as `associated_data`.
 *
 * Settings, as Vault's own tools read them: `VAULT_ADDR`, `VAULT_NAMESPACE`, `VAULT_CACERT`, and one way to sign in:
 * `VAULT_TOKEN` (or `VAULT_TOKEN_FILE`); AppRole with `VAULT_ROLE_ID` and `VAULT_SECRET_ID` (or `VAULT_SECRET_ID_FILE`)
 * at `VAULT_APPROLE_MOUNT` (default `approle`); or Kubernetes with `VAULT_K8S_ROLE`, the pod's service-account token
 * (or `VAULT_K8S_TOKEN_FILE`) at `VAULT_K8S_MOUNT` (default `kubernetes`).
 */
import "server-only";

import { type KeyService, KeyServiceError, transientStatus } from "./common";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

type Environment = Record<string, string | undefined>;

const SERVICE_ACCOUNT_TOKEN = "/var/run/secrets/kubernetes.io/serviceaccount/token";
const TIMEOUT_MS = 10_000;

export type VaultHttp = (
  method: "POST",
  path: string,
  body: unknown,
  headers: Record<string, string>,
) => Promise<{ status: number; body: unknown }>;

function readSetting(env: Environment, name: string): string | undefined {
  const inline = env[name]?.trim();
  if (inline) return inline;
  const file = env[`${name}_FILE`]?.trim();
  if (!file) return undefined;
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    throw new KeyServiceError(`${name}_FILE names ${file}, which can't be read`, false);
  }
}

function nodeHttp(env: Environment): VaultHttp {
  const address = env.VAULT_ADDR?.trim();
  if (!address) throw new KeyServiceError("VAULT_ADDR isn't set", false);
  const base = new URL(address);
  let ca: Buffer | undefined;
  const caFile = env.VAULT_CACERT?.trim();
  if (caFile) {
    try {
      ca = readFileSync(caFile);
    } catch {
      throw new KeyServiceError(`VAULT_CACERT names ${caFile}, which can't be read`, false);
    }
  }
  return (method, path, body, headers) =>
    new Promise((resolve, reject) => {
      const url = new URL(`/v1/${path}`, base);
      const payload = Buffer.from(JSON.stringify(body));
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(
        url,
        {
          method,
          headers: { ...headers, "content-type": "application/json", "content-length": String(payload.length) },
          timeout: TIMEOUT_MS,
          ...(ca ? { ca } : {}),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed: unknown = null;
            try {
              parsed = text ? JSON.parse(text) : null;
            } catch {
              parsed = text;
            }
            resolve({ status: response.statusCode ?? 0, body: parsed });
          });
          response.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error(`Vault didn't answer within ${TIMEOUT_MS / 1000} seconds`)));
      req.on("error", reject);
      req.end(payload);
    });
}

function vaultError(status: number, body: unknown): KeyServiceError {
  const errors = (body as { errors?: unknown })?.errors;
  const detail = Array.isArray(errors) && errors.length > 0 ? errors.join("; ") : `HTTP ${status}`;
  return new KeyServiceError(`Vault: ${detail}`, transientStatus(status));
}

function splitKeyRef(keyRef: string): { mount: string; name: string } {
  const slash = keyRef.lastIndexOf("/");
  if (slash <= 0 || slash === keyRef.length - 1) {
    throw new KeyServiceError(`"${keyRef}" isn't a Transit key; write it as <mount>/<key name>`, false);
  }
  return { mount: keyRef.slice(0, slash), name: keyRef.slice(slash + 1) };
}

export function vaultTransit(env: Environment = process.env, options: { http?: VaultHttp } = {}): KeyService {
  const http = options.http ?? nodeHttp(env);
  const namespace = env.VAULT_NAMESPACE?.trim();
  let token: Promise<string> | undefined;

  const call = async (path: string, body: unknown, withToken: boolean) => {
    const headers: Record<string, string> = {};
    if (namespace) headers["x-vault-namespace"] = namespace;
    if (withToken) headers["x-vault-token"] = await signIn();
    let response: { status: number; body: unknown };
    try {
      response = await http("POST", path, body, headers);
    } catch (error) {
      throw new KeyServiceError(`Vault can't be reached: ${(error as Error).message}`, true, { cause: error });
    }
    if (response.status < 200 || response.status >= 300) throw vaultError(response.status, response.body);
    return response.body as { data?: Record<string, unknown>; auth?: { client_token?: string } };
  };

  const login = async (path: string, body: Record<string, string>) => {
    const result = await call(path, body, false);
    const value = result.auth?.client_token;
    if (!value) throw new KeyServiceError("Vault's sign-in returned no token", false);
    return value;
  };

  function signIn(): Promise<string> {
    token ??= (async () => {
      const direct = readSetting(env, "VAULT_TOKEN");
      if (direct) return direct;
      const roleId = env.VAULT_ROLE_ID?.trim();
      if (roleId) {
        const secretId = readSetting(env, "VAULT_SECRET_ID");
        if (!secretId) throw new KeyServiceError("VAULT_ROLE_ID is set without VAULT_SECRET_ID", false);
        const mount = env.VAULT_APPROLE_MOUNT?.trim() || "approle";
        return login(`auth/${mount}/login`, { role_id: roleId, secret_id: secretId });
      }
      const role = env.VAULT_K8S_ROLE?.trim();
      if (role) {
        const file = env.VAULT_K8S_TOKEN_FILE?.trim() || SERVICE_ACCOUNT_TOKEN;
        let jwt: string;
        try {
          jwt = readFileSync(file, "utf8").trim();
        } catch {
          throw new KeyServiceError(`The Kubernetes service-account token at ${file} can't be read`, false);
        }
        const mount = env.VAULT_K8S_MOUNT?.trim() || "kubernetes";
        return login(`auth/${mount}/login`, { role, jwt });
      }
      throw new KeyServiceError("No way to sign in to Vault: set VAULT_TOKEN, VAULT_ROLE_ID or VAULT_K8S_ROLE", false);
    })();
    token.catch(() => {
      token = undefined;
    });
    return token;
  }

  return {
    id: "vault-transit",
    async encrypt(keyRef, plaintext, binding) {
      const { mount, name } = splitKeyRef(keyRef);
      const result = await call(
        `${mount}/encrypt/${encodeURIComponent(name)}`,
        {
          plaintext: Buffer.from(plaintext).toString("base64"),
          associated_data: Buffer.from(binding, "utf8").toString("base64"),
        },
        true,
      );
      const ciphertext = result.data?.ciphertext;
      if (typeof ciphertext !== "string") throw new KeyServiceError("Vault returned no ciphertext", false);
      return { keyRef, ciphertext: new Uint8Array(Buffer.from(ciphertext, "utf8")) };
    },
    async decrypt(keyRef, ciphertext, binding) {
      const { mount, name } = splitKeyRef(keyRef);
      const result = await call(
        `${mount}/decrypt/${encodeURIComponent(name)}`,
        {
          ciphertext: Buffer.from(ciphertext).toString("utf8"),
          associated_data: Buffer.from(binding, "utf8").toString("base64"),
        },
        true,
      );
      const plaintext = result.data?.plaintext;
      if (typeof plaintext !== "string") throw new KeyServiceError("Vault returned no plaintext", false);
      return new Uint8Array(Buffer.from(plaintext, "base64"));
    },
  };
}
