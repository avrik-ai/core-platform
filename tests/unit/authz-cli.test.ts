// @vitest-environment node
/** Parsing the authz commands (004 task T033). */
import { describe, expect, it } from "vitest";

import { parseAuthzArgs } from "../../src/tools/authz-cli.ts";
import { isAuthzCommand } from "../../src/tools/authz-usage.ts";

const env = { DATABASE_URL: "postgres://localhost/db" };

describe("authz command parsing", () => {
  it("recognizes authz commands", () => {
    expect(isAuthzCommand(["authz", "role", "list"])).toBe(true);
    expect(isAuthzCommand(["auth", "token", "list"])).toBe(false);
  });

  it("parses role assignment with exactly one principal", () => {
    expect(
      parseAuthzArgs(
        ["authz", "role", "assign", "--org", "acme", "--user", "a@example.com", "--role", "Org Owner"],
        env,
      ),
    ).toEqual({
      command: "authz role assign",
      options: { org: "acme", user: "a@example.com", role: "Org Owner" },
      databaseUrl: env.DATABASE_URL,
    });
    expect(parseAuthzArgs(["authz", "role", "assign", "--org", "acme", "--role", "Org Owner"], env)).toEqual({
      error: "authz role assign needs exactly one of --user, --team and --service-account",
    });
    expect(
      parseAuthzArgs(
        ["authz", "role", "assign", "--org", "acme", "--user", "a@example.com", "--team", "Ops", "--role", "x"],
        env,
      ),
    ).toHaveProperty("error");
  });

  it("refuses unknown commands and options, missing values and databases", () => {
    expect(parseAuthzArgs(["authz", "role", "fly"], env)).toHaveProperty("error");
    expect(parseAuthzArgs(["authz", "role", "list", "--org", "acme", "--colour", "red"], env)).toEqual({
      error: "Unknown option: --colour",
    });
    expect(parseAuthzArgs(["authz", "role", "list", "--org"], env)).toEqual({ error: "--org needs a value" });
    expect(parseAuthzArgs(["authz", "backend-key", "list"], {})).toEqual({
      error: "No database: pass --database-url or set DATABASE_URL",
    });
    expect(
      parseAuthzArgs(["authz", "policies", "show", "--org", "a", "--permission-set", "b", "--version", "x"], env),
    ).toEqual({
      error: "--version must be a number",
    });
  });
});
