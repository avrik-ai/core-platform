// @vitest-environment node
/**
 * defineExtension and composition (feature 012, task T004, contracts/extensions.md): an extension loads only with a
 * certificate signed by an accepted key for its own id, uses `platform:` only when the certificate allows it, and
 * clashes are refused naming both sides.
 */
import { afterEach, describe, expect, it } from "vitest";

import { checkExtensions } from "../../../src/server/extensions/compose";
import { defineExtension } from "../../../src/server/extensions/define-extension";
import type { ExtensionDeclaration } from "../../../src/server/extensions/types";
import { createCertificateSigner, TEST_KEYS_VARIABLE, testCertificate } from "../../extensions/certificates";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

const base = (overrides: Partial<ExtensionDeclaration> = {}): ExtensionDeclaration => ({
  id: "acme",
  version: "1.0.0",
  certificate: testCertificate({ id: "acme", features: ["acme-plus"] }),
  ...overrides,
});

const action = {
  label: "Manage it",
  description: "Manage it.",
  resourceType: "Org" as const,
  level: "admin" as const,
  use: "change" as const,
};

describe("defineExtension", () => {
  it("admits an extension with a certificate for its id, and takes the feature from it", () => {
    const extension = defineExtension(base());
    expect(extension.id).toBe("acme");
    expect(extension.feature).toBe("acme-plus");
    expect(extension.certificate.test).toBe(true);
  });

  it("refuses a certificate no accepted key signed", () => {
    const stranger = createCertificateSigner();
    expect(() => defineExtension(base({ certificate: stranger.sign({ id: "acme" }) }))).toThrow(
      /extension "acme": signed with a test key outside a test setup/,
    );
    const unknown = createCertificateSigner({ kid: "avrik-unknown" });
    expect(() => defineExtension(base({ certificate: unknown.sign({ id: "acme" }) }))).toThrow(
      /extension "acme": certificate isn't signed by Avrik/,
    );
  });

  it("refuses a certificate for another id", () => {
    expect(() => defineExtension(base({ certificate: testCertificate({ id: "other" }) }))).toThrow(
      'extension "acme": certificate is for "other"',
    );
  });

  it("refuses test-signed certificates in production without the opt-in", () => {
    const certificate = testCertificate({ id: "acme" });
    process.env = { ...process.env, NODE_ENV: "production" };
    delete process.env.CORE_PLATFORM_ALLOW_TEST_LICENSES;
    expect(() => defineExtension(base({ certificate }))).toThrow(/signed with a test key outside a test setup/);
    process.env.CORE_PLATFORM_ALLOW_TEST_LICENSES = "1";
    expect(defineExtension(base({ certificate })).id).toBe("acme");
  });

  it("refuses a tampered certificate", () => {
    const [header, , signature] = testCertificate({ id: "acme" }).split(".");
    const payload = Buffer.from(
      JSON.stringify({ kind: "extension", id: "acme", version: "1", features: ["xyz"], namespaces: [], iat: 1 }),
    ).toString("base64url");
    expect(() => defineExtension(base({ certificate: `${header}.${payload}.${signature}` }))).toThrow(
      /certificate isn't signed by Avrik/,
    );
  });

  it("refuses platform actions the certificate doesn't allow", () => {
    const certificate = testCertificate({ id: "acme", namespaces: [] });
    expect(() =>
      defineExtension(base({ certificate, authorization: { actions: { "platform:acme:manage": action } } })),
    ).toThrow('extension "acme": the certificate doesn\'t allow the "platform" namespace');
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
    for (const path of ["/sign-in/email", "/sign-up/*", "/reset-password", "/verify-email", "*", "acme"]) {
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
    const notes = defineExtension({ id: "notes", version: "1.0.0", certificate: testCertificate({ id: "notes" }) });
    expect(() => checkExtensions([notes], context)).toThrow(
      'extension "notes": the id "notes" is also declared by the module "notes"',
    );
  });

  it("refuses clashes between extensions and with the platform's Admin items", () => {
    const kind = { kind: "region" } as never;
    const one = defineExtension(base({ ruleKinds: [kind] }));
    const two = defineExtension({
      id: "beta",
      version: "1.0.0",
      certificate: testCertificate({ id: "beta" }),
      ruleKinds: [kind],
    });
    expect(() => checkExtensions([one, two], context)).toThrow(
      'extension "beta": the rule kind "region" is also declared by the extension "acme"',
    );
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

  it("keeps the test key in the environment only for this process", () => {
    testCertificate({ id: "acme" });
    expect(process.env[TEST_KEYS_VARIABLE]).toContain("test-");
  });
});
