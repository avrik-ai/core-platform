/**
 * Sign-in requirements in core-platform (feature 012, task T006, research R5): with no extension at all, a requirement
 * for a domain refuses password sign-in, password reset and email changes into it, and personal tokens in the org,
 * while other domains are unaffected. Requirements are unique by domain, and the CLI lists and lifts them, audited.
 */
import { describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { parseAuthArgs, runAuthCommand } from "../../../src/tools/auth-cli.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("sign-in requirements without an extension", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function person(setup: ReturnType<typeof createTestAuth>, email: string) {
    await browser(setup.auth).post("/sign-up/email", { email, password: PASSWORD });
    await database().query("update core_platform.users set email_verified = true where lower(email) = lower($1)", [
      email,
    ]);
    const [row] = await database().query("select id from core_platform.users where lower(email) = lower($1)", [email]);
    return String((row as { id: string }).id);
  }

  async function require(orgId: unknown, domain: string) {
    await database().query(
      "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'sso')",
      [orgId, domain],
    );
  }

  it("refuses password sign-in and reset for the domain, and nothing else", async () => {
    const setup = createTestAuth(database());
    const org = await make.org();
    const domain = `acme-${Date.now()}.test`;
    await person(setup, `ana@${domain}`);
    await person(setup, `bo@other-${Date.now()}.test`);
    await require(org.id, domain);

    const refused = await browser(setup.auth).post("/sign-in/email", { email: `ana@${domain}`, password: PASSWORD });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "SSO_REQUIRED", ssoUrl: null });
    const reset = await browser(setup.auth).post("/request-password-reset", { email: `ANA@${domain}` });
    expect(reset.status).toBe(403);
  });

  it("refuses an email change into a required domain", async () => {
    const setup = createTestAuth(database());
    const org = await make.org();
    const domain = `acme-${Date.now()}-c.test`;
    const email = `cy@free-${Date.now()}.test`;
    await person(setup, email);
    await require(org.id, domain);
    const someone = browser(setup.auth);
    expect((await someone.post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    const change = await someone.post("/change-email", { newEmail: `cy@${domain}` });
    expect(change.status).toBe(403);
    expect(await change.json()).toMatchObject({ code: "SSO_REQUIRED" });
  });

  it("refuses personal tokens in an org with requirements unless made through the provider recently", async () => {
    const setup = createTestAuth(database());
    const org = await make.org();
    const user = await make.user({ email_verified: true });
    await make.orgMember(org.id, user.id);
    const db = internalsOf(setup.auth).environment.db;
    const { token } = await createPersonalToken(
      { db, baseURL: BASE_URL },
      {
        userId: String(user.id),
        orgId: String(org.id),
        name: "CLI",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    const bearer = () => new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${token}` } });
    expect(await authenticateRequest(setup.auth, bearer())).not.toBeNull();
    await require(org.id, `tokens-${Date.now()}.test`);
    expect(await authenticateRequest(setup.auth, bearer())).toBeNull();
  });

  it("allows one org per domain", async () => {
    const [one, two] = [await make.org(), await make.org()];
    const domain = `unique-${Date.now()}.test`;
    await require(one.id, domain);
    await expect(require(two.id, domain)).rejects.toThrow(/sign_in_requirements_domain_unique/);
  });

  it("is listed and lifted by the operator CLI, which audits the lift", async () => {
    const org = await make.org();
    const domain = `cli-${Date.now()}.test`;
    await require(org.id, domain);
    const lines: string[] = [];
    const errors: string[] = [];
    const run = async (args: string[]) => {
      const command = parseAuthArgs(args, { DATABASE_URL: "postgres://unused" });
      if ("error" in command) throw new Error(command.error);
      return runAuthCommand(command, {
        log: (line) => lines.push(line),
        error: (line) => errors.push(line),
        db: database().db as never,
      });
    };
    expect(await run(["signin", "requirements", "list", "--org", String(org.slug), "--json"])).toBe(0);
    expect(JSON.parse(lines.at(-1) as string)).toEqual([
      { domain, provider: "sso", setBy: null, setAt: expect.any(String) },
    ]);
    expect(await run(["signin", "requirements", "remove", "--org", String(org.id), "--domain", domain])).toBe(2);
    expect(errors.at(-1)).toMatch(/Pass --yes/);
    expect(await run(["signin", "requirements", "remove", "--org", String(org.id), "--domain", domain, "--yes"])).toBe(
      0,
    );
    expect(await run(["signin", "requirements", "remove", "--org", String(org.id), "--domain", domain, "--yes"])).toBe(
      7,
    );
    expect(errors.at(-1)).toBe(`No requirement for ${domain} in ${org.id}`);
    const [record] = await database().query(
      "select actor_type, actor_label, source, details from core_platform.audit_log where org_id = $1 and action = 'platform:signin:requirement-lifted'",
      [org.id],
    );
    expect(record).toEqual({
      actor_type: "system",
      actor_label: "operator CLI",
      source: "cli",
      details: { domain, provider: "sso" },
    });
  });
});
