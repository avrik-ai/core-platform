/** The operator CLI's authentication commands against a real database (FR-021, research R20). */
import { describe, expect, it } from "vitest";

import { type AuthCommand, parseAuthArgs, runAuthCommand } from "../../../src/tools/auth-cli.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("core-platform auth", () => {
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
      await database().query(
        "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'sso')",
        [org.id, `cli-${String(org.id).slice(-12)}.example.com`],
      );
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
});
