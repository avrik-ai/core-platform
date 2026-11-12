/** The operator CLI's authentication commands against a real database (FR-021, research R20). */
import { describe, expect, it } from "vitest";

import { type AuthCommand, parseAuthArgs, runAuthCommand } from "../../../src/tools/auth-cli.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("core-platform auth, sso and scim", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function cli(...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const parsed = parseAuthArgs(args, {
      DATABASE_URL: database().url,
      CORE_PLATFORM_BASE_URL: "http://localhost:3100",
    });
    if ("error" in parsed) throw new Error(parsed.error);
    const code = await runAuthCommand(parsed as AuthCommand, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    return { code, out: lines.join("\n"), err: errors.join("\n") };
  }

  describe("auth token", () => {
    it("creates a personal token, shows it once, lists it without the secret, and revokes it", async () => {
      const org = await make.org();
      const user = await make.user();
      await make.orgMember(org.id, user.id);
      const created = await cli(
        "auth",
        "token",
        "create",
        "--org",
        String(org.slug),
        "--user",
        String(user.email),
        "--name",
        "Laptop",
        "--expires",
        "30",
      );
      expect(created.code).toBe(EXIT_CODES.ok);
      const token = created.out.match(/acp_[a-z0-9]{8}_[A-Za-z0-9]{32}/)?.[0];
      expect(token).toBeDefined();
      const id = created.out.match(/token ([0-9a-f-]{36})/)?.[1] ?? "";

      const listed = await cli("auth", "token", "list", "--user", String(user.email));
      expect(listed.out).toContain(id);
      expect(listed.out).toContain("active");
      expect(listed.out).not.toContain(token);

      expect((await cli("auth", "token", "revoke", "--id", id)).code).toBe(EXIT_CODES.ok);
      expect((await cli("auth", "token", "list", "--user", String(user.email))).out).toContain("revoked");

      const [record] = await database().query<{ actor_type: string; source: string }>(
        "select actor_type, source from core_platform.audit_log where resource_id = $1 and action = 'platform:auth:personal-token-created'",
        [id],
      );
      expect(record).toEqual({ actor_type: "system", source: "cli" });
    });

    it("answers an unknown org, person or token with exit code 7", async () => {
      const user = await make.user();
      expect(
        (
          await cli(
            "auth",
            "token",
            "create",
            "--org",
            "no-such-org",
            "--user",
            String(user.email),
            "--name",
            "x",
            "--expires",
            "1",
          )
        ).code,
      ).toBe(EXIT_CODES.notFound);
      expect((await cli("auth", "token", "list", "--user", "nobody@example.com")).code).toBe(EXIT_CODES.notFound);
      expect((await cli("auth", "token", "revoke", "--id", crypto.randomUUID())).code).toBe(EXIT_CODES.notFound);
      expect((await cli("auth", "token", "revoke", "--id", "not-a-uuid")).code).toBe(EXIT_CODES.notFound);
    });

    it("refuses a token for someone outside the org like a missing org, and an expiry past a year as usage", async () => {
      const org = await make.org();
      const outsider = await make.user();
      expect(
        (
          await cli(
            "auth",
            "token",
            "create",
            "--org",
            String(org.slug),
            "--user",
            String(outsider.email),
            "--name",
            "x",
            "--expires",
            "5",
          )
        ).code,
      ).toBe(EXIT_CODES.notFound);
      expect(
        (
          await cli(
            "auth",
            "token",
            "create",
            "--org",
            String(org.slug),
            "--user",
            String(outsider.email),
            "--name",
            "x",
            "--expires",
            "400",
          )
        ).code,
      ).toBe(EXIT_CODES.usage);
    });

    it("refuses to create a personal token in an SSO-required org (exit code 6)", async () => {
      const org = await make.org();
      const user = await make.user();
      await make.orgMember(org.id, user.id);
      await make.insert("org_domains", {
        id: crypto.randomUUID(),
        org_id: org.id,
        domain: `cli-${String(org.id).slice(-12)}.example.com`,
        verification_token: "token-0000000000000000",
        verified_at: new Date(),
        sso_required: true,
      });
      const refused = await cli(
        "auth",
        "token",
        "create",
        "--org",
        String(org.slug),
        "--user",
        String(user.email),
        "--name",
        "x",
        "--expires",
        "5",
      );
      expect(refused.code).toBe(EXIT_CODES.refused);
      expect(refused.err).toMatch(/single sign-on/);
    });
  });
  describe("sso", () => {
    it("adds, verifies and requires a domain, adds and lists a SAML connection, and removes both", async () => {
      const org = await make.org();
      const slug = String(org.slug);
      const domain = `cli-sso-${String(org.id).slice(-8)}.example.com`;
      const added = await cli("sso", "domain", "add", "--org", slug, domain);
      expect(added.code).toBe(EXIT_CODES.ok);
      expect(added.out).toContain(`_core-platform-verification.${domain}`);
      // No DNS record in tests, so verification fails, and requiring SSO is refused.
      expect((await cli("sso", "domain", "verify", "--org", slug, domain)).code).toBe(EXIT_CODES.failed);
      expect((await cli("sso", "domain", "require", "--org", slug, domain)).code).toBe(EXIT_CODES.usage);
      await database().query("update core_platform.org_domains set verified_at = now() where domain = $1", [domain]);
      expect((await cli("sso", "domain", "require", "--org", slug, domain)).code).toBe(EXIT_CODES.ok);
      expect((await cli("sso", "domain", "require", "--org", slug, domain, "--off")).code).toBe(EXIT_CODES.ok);

      const metadata = join(tmpdir(), `idp-${process.pid}.xml`);
      writeFileSync(
        metadata,
        `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.example.test/saml">
           <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
             <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.test/sso"/>
           </IDPSSODescriptor>
         </EntityDescriptor>`,
      );
      const saml = await cli(
        "sso",
        "provider",
        "add-saml",
        "--org",
        slug,
        "--id",
        "cli-saml",
        "--metadata",
        metadata,
        "--domain",
        domain,
      );
      expect(saml.code).toBe(EXIT_CODES.ok);
      expect(saml.out).toContain("/api/auth/sso/saml2/sp/acs/cli-saml");
      const listed = await cli("sso", "provider", "list", "--org", slug);
      expect(listed.out).toContain("cli-saml  saml  https://idp.example.test/saml");
      expect(listed.out).toContain("verified");
      expect((await cli("sso", "domain", "remove", "--org", slug, domain)).code).toBe(EXIT_CODES.refused);
      expect((await cli("sso", "provider", "remove", "--org", slug, "--id", "cli-saml")).code).toBe(EXIT_CODES.ok);
      expect((await cli("sso", "domain", "remove", "--org", slug, domain)).code).toBe(EXIT_CODES.ok);
      const sources = await database().query<{ source: string }>(
        "select distinct source from core_platform.audit_log where org_id = $1 and action like 'platform:sso:%'",
        [org.id],
      );
      expect(sources).toEqual([{ source: "cli" }]);
    });

    it("refuses a domain another org holds, and answers another org's connection like a missing one", async () => {
      const [owner, other] = [await make.org(), await make.org()];
      const domain = `cli-held-${String(owner.id).slice(-8)}.example.com`;
      await cli("sso", "domain", "add", "--org", String(owner.slug), domain);
      expect((await cli("sso", "domain", "add", "--org", String(other.slug), domain)).code).toBe(EXIT_CODES.refused);
      expect((await cli("sso", "domain", "verify", "--org", String(other.slug), domain)).code).toBe(
        EXIT_CODES.notFound,
      );
      expect((await cli("sso", "provider", "remove", "--org", String(other.slug), "--id", "nothing-here")).code).toBe(
        EXIT_CODES.notFound,
      );
      expect((await cli("sso", "provider", "list", "--org", "no-such-org")).code).toBe(EXIT_CODES.notFound);
    });
  });
  describe("scim token", () => {
    it("creates a token with the base URL, lists it without the secret, and revokes it so SCIM refuses it", async () => {
      const org = await make.org();
      expect((await cli("scim", "token", "create", "--org", String(org.slug), "--name", "Okta")).code).not.toBe(
        EXIT_CODES.ok,
      );
      // SCIM manages only people in the org's verified domains, so a token needs one first.
      await database().query(
        "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, $2, 'token-cli-scim-domain', now())",
        [org.id, `cli-${String(org.id).slice(-12)}.example.com`],
      );
      const created = await cli("scim", "token", "create", "--org", String(org.slug), "--name", "Okta");
      expect(created.code).toBe(EXIT_CODES.ok);
      expect(created.out).toContain("Base URL: http://localhost:3100/api/core-platform/v1/scim/v2");
      const token = created.out.match(/scim_[a-z0-9]{8}_[A-Za-z0-9]{32}/)?.[0] ?? "";
      const id = created.out.match(/token ([0-9a-f-]{36})/)?.[1] ?? "";
      const listed = await cli("scim", "token", "list", "--org", String(org.slug));
      expect(listed.out).toContain(id);
      expect(listed.out).not.toContain(token);
      expect((await cli("scim", "token", "revoke", "--org", String(org.slug), "--id", id)).code).toBe(EXIT_CODES.ok);
      expect((await cli("scim", "token", "list", "--org", String(org.slug))).out).toContain("revoked");
      const other = await make.org();
      expect((await cli("scim", "token", "revoke", "--org", String(other.slug), "--id", id)).code).toBe(
        EXIT_CODES.notFound,
      );
    });
  });
});
