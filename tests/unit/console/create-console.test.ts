// @vitest-environment node
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ConsoleDeclarationError, defineModule } from "../../../src/platform/module/define-module";
import { consoleMailer } from "../../../src/server/auth/mailer";
import type { ModuleAuthorization } from "../../../src/server/authz/declarations";
import { consoleInternalsOf, createConsole } from "../../../src/server/console/create-console";
import { buildRouteTable } from "../../../src/server/console/routes";
import { defineBrand } from "../../../src/ui/brand/define-brand";
import { appFor, authorizationFor, fakeModule, load } from "./helpers";

// Nothing connects until a query runs, and creating a console runs none.
const database = drizzle(new pg.Pool({ connectionString: "postgres://localhost:1/never" }));
const options = (modules: ReturnType<typeof defineModule>[]) => ({
  brand: defineBrand({ name: "Example Console" }),
  landing: load,
  modules,
  database,
  auth: {
    baseURL: "http://localhost:3200",
    secret: "a-secret-that-is-at-least-32-characters",
    mailer: consoleMailer(),
  },
});

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConsoleDeclarationError);
    return error as ConsoleDeclarationError;
  }
  throw new Error("createConsole accepted the declaration");
};

describe("createConsole (feature 007, contracts/console.md)", () => {
  const settings = { label: "Notes", schema: z.object({ days: z.number() }), defaults: { days: 30 } };
  const notes = defineModule(fakeModule("notes", { app: appFor("notes", { settings }) }));
  const reports = defineModule(
    fakeModule("reports", { app: appFor("reports", { license: { required: true } }), admin: [] }),
  );

  it("returns every member in the contract", () => {
    const cp = createConsole(options([notes, reports]));
    for (const member of [
      "auth",
      "authz",
      "directory",
      "RootLayout",
      "ShellLayout",
      "Page",
      "Loading",
      "NotFound",
      "metadata",
      "pageMetadata",
      "viewport",
      "api",
      "proxy",
      "start",
      "routes",
    ]) {
      expect(cp, member).toHaveProperty(member);
    }
    expect(Object.keys(cp.api).sort()).toEqual(["DELETE", "GET", "PATCH", "POST", "PUT"]);
  });

  it("lists the route table of its modules", () => {
    const cp = createConsole(options([notes, reports]));
    expect(cp.routes()).toEqual(buildRouteTable([notes, reports]).routes);
  });

  it("gives authorization every module's declaration, with the license, and the directory every App module", () => {
    const cp = createConsole(options([notes, reports]));
    expect(cp.authz.definition.modules.has("notes")).toBe(true);
    expect(cp.directory.modules.map((module) => [module.id, module.licensed, module.hasSettings])).toEqual([
      ["notes", false, true],
      ["reports", true, false],
    ]);
    const internals = consoleInternalsOf(cp);
    expect(internals.authorization.find((module) => module.id === "reports")?.license).toEqual({ required: true });
  });

  it("reserves the console's own paths for org and App slugs", () => {
    const cp = createConsole({ ...options([notes]), reservedPaths: ["brand"] });
    const { reservedSlugs } = consoleInternalsOf(cp);
    expect(reservedSlugs.org).toEqual(expect.arrayContaining(["sign-in", "api", "brand"]));
    expect(reservedSlugs.app).toEqual(["settings", "admin", "deletion"]);
  });

  it("refuses two modules with the same id", () => {
    expect(refusal(() => createConsole(options([notes, notes]))).module).toBe("notes");
  });

  it("refuses a console with no modules", () => {
    expect(refusal(() => createConsole(options([]))).problem).toMatch(/module/);
  });

  it.each([
    ["a nav item", { nav: [{ label: "X", page: "items", action: "notes:item:fly" }] }],
    ["a page", { pages: { items: { action: "notes:item:fly", load } }, nav: [] }],
    ["a dashboard", { dashboard: { action: "notes:item:fly", load } }],
    ["an Admin item", { admin: [{ label: "X", path: "x", action: "notes:item:fly", load }] }],
  ])("refuses %s whose action no module or the platform declares", (_case, overrides) => {
    const module = defineModule(fakeModule("notes", overrides as never));
    expect(refusal(() => createConsole(options([module]))).problem).toMatch(/notes:item:fly/);
  });

  it("refuses an Admin item whose action applies only inside Apps", () => {
    const module = defineModule(
      fakeModule("notes", { admin: [{ label: "X", path: "x", action: "notes:item:read", load }] }),
    );
    expect(refusal(() => createConsole(options([module]))).problem).toMatch(/org-level/);
  });

  it("accepts an Admin item that uses a platform action", () => {
    const module = defineModule(
      fakeModule("notes", { admin: [{ label: "X", path: "x", action: "platform:settings:manage", load }] }),
    );
    expect(() => createConsole(options([module]))).not.toThrow();
  });

  it("keeps feature 004's checks across modules", () => {
    const clash = defineModule(
      fakeModule("tasks", {
        authorization: authorizationFor("tasks", {
          actions: {
            "notes:item:read": {
              label: "Steal",
              description: "Another module's action.",
              resourceType: "Item",
              level: "read",
            },
          },
        }),
        nav: [],
        pages: {},
        dashboard: undefined,
        admin: [],
      }),
    );
    expect(() => createConsole(options([notes, clash]))).toThrow();
  });

  it("refuses a module whose events clash with its actions or name another module (feature 011)", () => {
    const withEvents = (events: ModuleAuthorization["events"]) =>
      defineModule(fakeModule("tasks", { authorization: authorizationFor("tasks", { events }) }));
    const event = { label: "Exported", description: "An item was exported.", resourceType: "Item" };
    expect(() => createConsole(options([notes, withEvents({ "tasks:item:export": event })]))).not.toThrow();
    expect(() => createConsole(options([notes, withEvents({ "tasks:item:read": event })]))).toThrow(
      /module "tasks": event "tasks:item:read" has the name of an action or group/,
    );
    expect(() => createConsole(options([notes, withEvents({ "notes:item:export": event })]))).toThrow(
      /module "tasks": event "notes:item:export" must be named/,
    );
  });
});
