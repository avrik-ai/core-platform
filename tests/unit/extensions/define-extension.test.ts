// @vitest-environment node
/**
 * defineExtension and composition (feature 012, task T004, contracts/extensions.md): an extension declares its licensed
 * feature and the public keys its license keys are signed with, and clashes are refused naming both sides.
 */

import { afterEach, describe, expect, it } from "vitest";

import { checkExtensions } from "../../../src/server/extensions/compose";
import { defineExtension } from "../../../src/server/extensions/define-extension";
import type { ExtensionDeclaration } from "../../../src/server/extensions/types";
import { forgetTrustedLicenseKeys, trustedKeys } from "../../../src/server/license/keys";
import { generateKeyPairSync } from "node:crypto";

afterEach(() => {
  forgetTrustedLicenseKeys();
});

const base = (overrides: Partial<ExtensionDeclaration> = {}): ExtensionDeclaration => ({
  id: "acme",
  version: "1.0.0",
  licensing: { feature: "acme-plus" },
  ...overrides,
});

const action = {
  label: "Manage it",
  description: "Manage it.",
  resourceType: "Org" as const,
  level: "admin" as const,
  use: "change" as const,
};

const publicJwk = (kid: string) => {
  const x = String(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x);
  return { kty: "OKP", crv: "Ed25519", x, kid };
};

describe("defineExtension", () => {
  it("takes the licensed feature from the declaration", () => {
    expect(defineExtension(base()).feature).toBe("acme-plus");
    expect(defineExtension(base({ licensing: undefined as never })).feature).toBeNull();
  });

  it("refuses a feature name outside the pattern", () => {
    expect(() => defineExtension(base({ licensing: { feature: "Acme Plus" } }))).toThrow(
      /extension "acme": the licensed feature must match/,
    );
  });

  it("trusts the extension's license public keys in this process", () => {
    const key = publicJwk("acme-1");
    defineExtension(base({ licensing: { feature: "acme-plus", publicKeys: { keys: [key] } } }));
    expect(trustedKeys().map((trusted) => trusted.kid)).toEqual(["acme-1"]);
    // Defining it again with the same key is fine.
    defineExtension(base({ licensing: { feature: "acme-plus", publicKeys: { keys: [key] } } }));
    expect(trustedKeys()).toHaveLength(1);
  });

  it("refuses private keys, test key ids and a different key under a trusted id", () => {
    const key = publicJwk("acme-1");
    const withKeys = (keys: Record<string, unknown>[]) =>
      defineExtension(base({ licensing: { feature: "acme-plus", publicKeys: { keys } } }));
    expect(() => withKeys([{ ...key, d: "secret" }])).toThrow(/extension "acme": .*private key/);
    expect(() => withKeys([{ ...key, kid: "test-acme" }])).toThrow(/is a test key id/);
    withKeys([key]);
    expect(() => withKeys([publicJwk("acme-1")])).toThrow(/already trusted with a different key/);
  });

  it("refuses actions outside platform:<noun>:<verb> and without a use", () => {
    expect(() => defineExtension(base({ authorization: { actions: { "acme:thing:manage": action } } }))).toThrow(
      /must be named "platform:<noun>:<verb>"/,
    );
    expect(() =>
      defineExtension(
        base({ authorization: { actions: { "platform:acme:manage": { ...action, use: "edit" as never } } } }),
      ),
    ).toThrow(/needs a use of read, remove or change/);
  });

  it("refuses a bad id", () => {
    expect(() => defineExtension(base({ id: "Acme" }))).toThrow(/the id must match/);
    expect(() => defineExtension(base({ id: "platform" }))).toThrow(/platform/);
  });

  it("refuses condition kinds, which are built into core-platform", () => {
    const declaration = { ...base(), ruleKinds: [{ kind: "region" }] } as never;
    expect(() => defineExtension(declaration)).toThrow(
      /condition kinds are built into core-platform and extensions can't add them/,
    );
  });

  it("refuses duplicates inside one extension", () => {
    const provider = { id: "acme-sso", satisfies: async () => false };
    expect(() => defineExtension(base({ signIn: { providers: [provider, provider] } }))).toThrow(
      /sign-in provider "acme-sso" is declared twice/,
    );
    const item = {
      group: "security" as const,
      path: "acme",
      label: "Acme",
      action: "platform:acme:manage",
      unlicensed: "upgrade" as const,
      load: async () => ({ default: () => null }),
    };
    expect(() => defineExtension(base({ admin: [item, item] }))).toThrow(/Admin item security\/acme is declared twice/);
  });

  it("refuses a provider plugin that adds fields to a core model", () => {
    const provider = {
      id: "acme-sso",
      satisfies: async () => false,
      plugins: [{ id: "acme-plugin", schema: { session: { fields: { acmeTenant: { type: "string" } } } } }],
    };
    expect(() => defineExtension(base({ signIn: { providers: [provider] } }))).toThrow(
      'extension "acme": sign-in provider "acme-sso": plugin "acme-plugin" adds the field "acmeTenant" to the core model "session"',
    );
  });

  it("takes a provider's rate limits for its own paths, and refuses them for core's", () => {
    const provider = (rateLimits: Record<string, { window: number; max: number } | false>) => ({
      signIn: { providers: [{ id: "acme-sso", satisfies: async () => false, rateLimits }] },
    });
    expect(() =>
      defineExtension(base(provider({ "/acme/v2/*": false, "/acme/token": { window: 60, max: 10 } }))),
    ).not.toThrow();
    for (const path of [
      "/sign-in/email",
      "/sign-up/*",
      "/reset-password",
      "/verify-email",
      "/core-platform/token",
      "/callback/*",
      "/get-session",
      "*",
      "acme",
    ]) {
      expect(() => defineExtension(base(provider({ [path]: false }))), path).toThrow(
        `sign-in provider "acme-sso" can't set the rate limit of "${path}"`,
      );
    }
    expect(() => defineExtension(base(provider({ "/acme/v2/*": { window: 0, max: 10 } })))).toThrow(
      "needs a whole window and max above 0",
    );
  });
});

describe("checkExtensions", () => {
  const context = { moduleIds: ["notes"], platformAdminPaths: ["security/roles"] };

  it("refuses an extension with a module's id, naming both", () => {
    const notes = defineExtension({ id: "notes", version: "1.0.0" });
    expect(() => checkExtensions([notes], context)).toThrow(
      'extension "notes": the id "notes" is also declared by the module "notes"',
    );
  });

  it("refuses clashes with the platform's Admin items", () => {
    const roles = defineExtension(
      base({
        admin: [
          {
            group: "security",
            path: "roles",
            label: "Roles",
            action: "platform:role:read",
            unlicensed: "upgrade",
            load: async () => ({ default: () => null }),
          },
        ],
      }),
    );
    expect(() => checkExtensions([roles], context)).toThrow(
      /the Admin item security\/roles is also declared by the platform/,
    );
  });
});
