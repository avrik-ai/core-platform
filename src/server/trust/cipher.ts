/**
 * Policy text, encrypted (docs/security.md): AES-256-GCM under the `policy` key, with a random 96-bit nonce, written
 * `p1.<key version>.<base64url nonce>.<base64url ciphertext and tag>`. The associated data names the record the text
 * belongs to, so a ciphertext copied to another policy, org or rule doesn't decrypt.
 */
import "server-only";

import { canonicalJson } from "./canonical";
import type { KeyCache } from "./seal";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const FORMAT = /^p1\.([1-9][0-9]{0,5})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)$/;

/** What a policy's ciphertext is bound to. */
export type PolicyBinding = {
  id: string;
  orgId: string | null;
  kind: string;
  permissionSetVersionId: string | null;
  ruleIndex: number | null;
  systemKey: string | null;
};

function associatedData(binding: PolicyBinding): Buffer {
  return Buffer.from(
    canonicalJson([
      "core-platform/policy/v1",
      binding.id,
      binding.orgId,
      binding.kind,
      binding.permissionSetVersionId,
      binding.ruleIndex,
      binding.systemKey,
    ]),
  );
}

export function isEncrypted(value: string): boolean {
  return FORMAT.test(value);
}

export function encryptPolicy(keys: KeyCache, binding: PolicyBinding, text: string): string {
  const version = keys.current.version;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.purpose("policy", version) as Buffer, nonce);
  cipher.setAAD(associatedData(binding));
  const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `p1.${version}.${nonce.toString("base64url")}.${sealed.toString("base64url")}`;
}

/** The policy's text, or null when it doesn't decrypt for this record. */
export function decryptPolicy(keys: KeyCache, binding: PolicyBinding, value: string): string | null {
  const match = FORMAT.exec(value);
  if (!match) return null;
  const key = keys.purpose("policy", Number(match[1]));
  if (!key) return null;
  const sealed = Buffer.from(match[3] as string, "base64url");
  if (sealed.length < 17) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(match[2] as string, "base64url"));
    decipher.setAAD(associatedData(binding));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** A policy row's binding. */
export function bindingOf(row: {
  id: string;
  orgId: string | null;
  kind: string;
  permissionSetVersionId: string | null;
  ruleIndex: number | null;
  systemKey: string | null;
}): PolicyBinding {
  return {
    id: row.id,
    orgId: row.orgId,
    kind: row.kind,
    permissionSetVersionId: row.permissionSetVersionId,
    ruleIndex: row.ruleIndex,
    systemKey: row.systemKey,
  };
}

/**
 * A stored policy's text: decrypted when it's encrypted, as it is when stored from before the installation was
 * protected (sealed, and encrypted by `trust upgrade`), or null when it doesn't decrypt for this record.
 */
export function policyText(
  keys: KeyCache,
  row: Parameters<typeof bindingOf>[0] & { cedarText: string },
): string | null {
  return isEncrypted(row.cedarText) ? decryptPolicy(keys, bindingOf(row), row.cedarText) : row.cedarText;
}
