// @vitest-environment node
/** Parsing the authentication commands (contracts/screens-cli-go.md, "CLI commands"). */
import { describe, expect, it } from "vitest";

import { parseAuthArgs } from "../../src/tools/auth-cli.ts";
import { isAuthCommand } from "../../src/tools/auth-usage.ts";

const env = { DATABASE_URL: "postgres://localhost/x" };

describe("parseAuthArgs", () => {
  it("reads a command, its options and the database", () => {
    expect(
      parseAuthArgs(
        ["auth", "token", "create", "--org", "acme", "--user", "a@example.com", "--name", "CLI", "--expires", "30"],
        env,
      ),
    ).toMatchObject({
      command: "auth token create",
      options: { org: "acme", user: "a@example.com", name: "CLI", expires: "30" },
      databaseUrl: "postgres://localhost/x",
    });
  });

  it("prefers --database-url and --base-url over the environment", () => {
    const parsed = parseAuthArgs(
      [
        "auth",
        "token",
        "list",
        "--user",
        "a@example.com",
        "--database-url",
        "postgres://other/y",
        "--base-url",
        "https://c.example.com",
      ],
      { ...env, CORE_PLATFORM_BASE_URL: "https://env.example.com" },
    );
    expect(parsed).toMatchObject({ databaseUrl: "postgres://other/y", baseUrl: "https://c.example.com" });
  });

  it.each([
    [["auth", "token", "create", "--org", "acme"], /needs --user/],
    [["auth", "token", "revoke"], /needs --id/],
    [["auth", "token", "revoke", "--id"], /--id needs a value/],
    [["auth", "token", "revoke", "--id", "x", "--color", "red"], /Unknown option/],
    [["auth", "token", "revoke", "--id", "x", "extra"], /Unexpected argument/],
    [["auth", "nothing"], /Unknown command/],
  ])("refuses %j", (args, error) => {
    const parsed = parseAuthArgs(args, env);
    expect("error" in parsed && parsed.error).toMatch(error);
  });

  it("needs a database", () => {
    const parsed = parseAuthArgs(["auth", "token", "list", "--user", "a@example.com"], {});
    expect("error" in parsed && parsed.error).toMatch(/No database/);
  });

  it("recognizes the authentication command groups", () => {
    expect(isAuthCommand(["auth", "token"])).toBe(true);
    expect(isAuthCommand(["signin", "requirements"])).toBe(true);
    expect(isAuthCommand(["sso", "domain"])).toBe(false);
    expect(isAuthCommand(["scim", "token"])).toBe(false);
    expect(isAuthCommand(["migrate"])).toBe(false);
  });
});
