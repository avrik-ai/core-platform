/**
 * The licensing CLI against real Postgres (feature 009 tasks T028 and T058): the installation key, billing grants,
 * and usage errors. The CLI acts as the installation, audited with the actor `system` and source `cli`.
 */
import { afterEach, describe, expect, it } from "vitest";

import { forgetTrustedLicenseKeys } from "../../../src/server/license/keys.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { parseLicenseArgs, runLicenseCommand } from "../../../src/tools/license-cli.ts";
import { claims, createTestSigner, tamper } from "../../support/license-signer.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, licenseWorld } from "./helpers.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("licensing CLI", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);

  afterEach(() => {
    forgetTrustedLicenseKeys();
  });

  async function cli(...args: string[]) {
    return cliWith({}, ...args);
  }

  async function cliWith(env: Record<string, string>, ...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseLicenseArgs(args, { DATABASE_URL: "postgres://unused" });
    if ("error" in command) return { code: EXIT_CODES.usage, out: "", err: command.error };
    const code = await runLicenseCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
      env: { ...process.env, ...env },
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  const file = (text: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "license-")), "key.txt");
    writeFileSync(path, text);
    return path;
  };

  describe("license", () => {
    it("installs, shows, replaces and removes the installation key, never printing it", async () => {
      const w = world();
      expect((await cli("license", "remove")).code).toBe(EXIT_CODES.notFound);
      const key = await w.keyFor(null);
      expect((await cli("license", "install", "--file", file(tamper(key)))).code).toBe(EXIT_CODES.refused);
      const installed = await cli("license", "install", "--file", file(key));
      expect(installed.code).toBe(EXIT_CODES.ok);
      expect(installed.out).toContain("Installed the installation key");
      const shown = await cli("license", "show");
      expect(shown.out).toContain(`Installation id: ${await w.installationId()}`);
      expect(shown.out).toContain("Installation key: ");
      expect(shown.out).not.toContain(key);
      const replaced = await cli("license", "install", "--file", file(await w.keyFor(null, 100)));
      expect(replaced.out).toContain("Replaced the installation key");
      expect((await cli("license", "remove")).code).toBe(EXIT_CODES.ok);
      const audit = await auditActions(database, null, "license.");
      expect(audit.map((row) => [row.action, row.actor_type, row.source])).toEqual([
        ["license.added", "system", "cli"],
        ["license.replaced", "system", "cli"],
        ["license.removed", "system", "cli"],
      ]);
      expect(JSON.stringify(audit)).not.toContain(key);
    });

    it("verifies a product's key with the public keys in CORE_PLATFORM_LICENSE_PUBLIC_KEYS", async () => {
      const w = world();
      const product = await createTestSigner({ kid: "product-1" });
      const now = Math.floor(Date.now() / 1000);
      const key = await product.sign(
        claims({ scope: { installation: await w.installationId() }, nbf: now - 60, exp: now + 86_400 }),
      );
      const refused = await cli("license", "install", "--file", file(key));
      expect(refused.code).toBe(EXIT_CODES.refused);
      expect(refused.err).toMatch(/signed by a key this product trusts/);
      const env = { CORE_PLATFORM_LICENSE_PUBLIC_KEYS: JSON.stringify(product.publicJwks) };
      expect((await cliWith(env, "license", "install", "--file", file(key))).code).toBe(EXIT_CODES.ok);
      expect((await cliWith(env, "license", "show")).out).not.toContain("invalid");
      expect((await cli("license", "remove")).code).toBe(EXIT_CODES.ok);
    });

    it("refuses an org's key as the installation key", async () => {
      const w = world();
      const { org } = await w.org();
      expect((await cli("license", "install", "--file", file(await w.keyFor(org.id)))).code).toBe(EXIT_CODES.refused);
    });
  });

  describe("entitlements", () => {
    it("grants by slug or id, repeats without a change, changes, lists and revokes", async () => {
      const w = world();
      const { org } = await w.org();
      // The console's built-in sync registered reports in module_registry, which the CLI checks.
      const grant = [
        "entitlements",
        "grant",
        "--org",
        String(org.slug),
        "--module",
        "reports",
        "--seats",
        "5",
        "--ends",
        "2099-12-31",
      ];
      expect((await cli(...grant)).code).toBe(EXIT_CODES.ok);
      expect((await cli(...grant)).out).toContain("already has this grant");
      expect(
        (await cli("entitlements", "grant", "--org", String(org.id), "--module", "reports", "--seats", "6")).code,
      ).toBe(EXIT_CODES.ok);
      const listed = await cli("entitlements", "list", "--org", String(org.slug));
      expect(listed.out).toContain("reports: 6 seats, no end");
      expect((await cli("entitlements", "revoke", "--org", String(org.slug), "--module", "reports")).code).toBe(
        EXIT_CODES.ok,
      );
      expect((await cli("entitlements", "revoke", "--org", String(org.slug), "--module", "reports")).code).toBe(
        EXIT_CODES.notFound,
      );
      const audit = await auditActions(database, org.id, "entitlement.");
      expect(audit.map((row) => [row.action, row.actor_type, row.source])).toEqual([
        ["entitlement.granted", "system", "cli"],
        ["entitlement.changed", "system", "cli"],
        ["entitlement.revoked", "system", "cli"],
      ]);
    });

    it("checks module ids against the module registry, and refuses bad options", async () => {
      const w = world();
      const { org } = await w.org();
      expect((await cli("entitlements", "grant", "--org", String(org.slug), "--module", "nothing")).code).toBe(
        EXIT_CODES.usage,
      );
      expect(
        (await cli("entitlements", "grant", "--org", String(org.slug), "--module", "reports", "--seats", "x")).code,
      ).toBe(EXIT_CODES.usage);
      expect(
        (await cli("entitlements", "grant", "--org", String(org.slug), "--module", "reports", "--ends", "soon")).code,
      ).toBe(EXIT_CODES.usage);
      expect((await cli("entitlements", "grant", "--org", "no-such-org", "--module", "reports")).code).toBe(
        EXIT_CODES.notFound,
      );
      expect((await cli("entitlements", "grant", "--module", "reports")).code).toBe(EXIT_CODES.usage);
    });
  });
});
