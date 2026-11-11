// @vitest-environment node
import { describe, expect, it } from "vitest";

import { ConsoleDeclarationError, defineModule } from "../../../src/platform/module/define-module";
import { appFor, authorizationFor, fakeModule, load } from "./helpers";

const refusal = (declaration: Parameters<typeof defineModule>[0]) => {
  try {
    defineModule(declaration);
  } catch (error) {
    expect(error).toBeInstanceOf(ConsoleDeclarationError);
    return error as ConsoleDeclarationError;
  }
  throw new Error("defineModule accepted the declaration");
};

describe("defineModule (feature 007, contracts/console.md)", () => {
  it("returns feature 004's and 005's declarations unchanged (FR-002)", () => {
    const declaration = fakeModule("notes");
    const module = defineModule(declaration);
    expect(module.authorization).toBe(declaration.authorization);
    expect(module.app).toBe(declaration.app);
    expect(module).toMatchObject({ id: "notes", label: "Notes", version: "1.0.0", description: "The notes module." });
  });

  it("takes the license from 005's declaration", () => {
    const module = defineModule(fakeModule("reports", { app: appFor("reports", { license: { required: true } }) }));
    expect(module.license).toEqual({ required: true });
    expect(defineModule(fakeModule("notes")).license).toBeUndefined();
  });

  it("works without an App declaration, using the authorization label", () => {
    const module = defineModule({ ...fakeModule("status"), app: undefined, settingsTab: undefined });
    expect(module).toMatchObject({ id: "status", label: "Status", description: "" });
  });

  it("refuses an App declaration for another module", () => {
    const error = refusal({ ...fakeModule("notes"), app: appFor("tasks") });
    expect(error).toMatchObject({ module: "notes" });
    expect(error.problem).toMatch(/tasks/);
  });

  it.each(["home", "settings", "m"])("refuses the reserved module id %s", (id) => {
    expect(refusal(fakeModule(id)).problem).toMatch(/reserved/);
  });

  it("refuses a nav item that opens a page the module doesn't declare", () => {
    const error = refusal(fakeModule("notes", { nav: [{ label: "Lost", page: "lost", action: "notes:item:read" }] }));
    expect(error.problem).toMatch(/lost/);
  });

  it("refuses pages that match the same addresses", () => {
    const declaration = fakeModule("notes", {
      pages: {
        "items/[id]": { action: "notes:item:read", load },
        "items/[slug]": { action: "notes:item:read", load },
      },
      nav: [],
    });
    expect(refusal(declaration).problem).toMatch(/items\/\[id\].*items\/\[slug\]|items\/\[slug\].*items\/\[id\]/);
  });

  it("refuses Admin items with the same path", () => {
    const declaration = fakeModule("notes", {
      admin: [
        { label: "A", path: "retention", action: "notes:settings:manage", load },
        { label: "B", path: "retention", action: "notes:settings:manage", load },
      ],
    });
    expect(refusal(declaration).problem).toMatch(/retention/);
  });

  it("refuses a page pattern that can't be compiled", () => {
    const declaration = fakeModule("notes", {
      pages: { "a/[...rest]/b": { action: "notes:item:read", load } },
      nav: [],
    });
    expect(refusal(declaration).problem).toMatch(/a\/\[\.\.\.rest\]\/b/);
  });

  it.each(["blue", "#12f", "#1234567"])("refuses the accent %j", (accent) => {
    expect(refusal(fakeModule("notes", { accent: accent as `#${string}` })).problem).toMatch(/#rrggbb/);
  });

  it.each(["general", "members", "modules"])(
    "refuses the module id %s when the module has settings, whose tab the built-in one would hide",
    async (id) => {
      const { z } = await import("zod");
      const app = appFor(id, { settings: { label: "Settings", schema: z.object({}), defaults: {} } });
      expect(refusal(fakeModule(id, { app })).problem).toMatch(/settings tab/);
      expect(() => defineModule(fakeModule(id, { app: appFor(id) }))).not.toThrow();
    },
  );

  it("refuses a custom settings tab without settings to edit", () => {
    const declaration = fakeModule("notes", { settingsTab: () => null });
    expect(refusal(declaration).problem).toMatch(/settings/);
  });

  it("accepts a custom settings tab when the module declares settings", async () => {
    const { z } = await import("zod");
    const app = appFor("notes", { settings: { label: "Notes", schema: z.object({}), defaults: {} } });
    const tab = () => null;
    expect(defineModule(fakeModule("notes", { app, settingsTab: tab })).settingsTab).toBe(tab);
  });

  it("refuses a declaration with no authorization id", () => {
    const declaration = fakeModule("notes", { authorization: { ...authorizationFor("notes"), id: "" } });
    expect(refusal(declaration).problem).toMatch(/id/);
  });

  describe("upgrade (feature 009, FR-021)", () => {
    const paid = (upgrade: object) =>
      fakeModule("reports", { app: appFor("reports", { license: { required: true } }), upgrade } as never);

    it("is only for paid modules, naming the module", () => {
      const problem = refusal(fakeModule("notes", { upgrade: { text: "Buy it" } } as never));
      expect(problem.module).toBe("notes");
      expect(problem.problem).toMatch(/paid modules/);
    });

    it("takes text of up to 500 characters, an https URL or a console path, and a label defaulting to Learn more", () => {
      const module = defineModule(paid({ text: "x".repeat(500), href: "https://example.com/plans" }));
      expect(module.upgrade).toEqual({ text: "x".repeat(500), href: "https://example.com/plans", label: "Learn more" });
      expect(defineModule(paid({ href: "/pricing", label: "See plans" })).upgrade?.label).toBe("See plans");
      expect(refusal(paid({ text: "x".repeat(501) })).problem).toMatch(/500/);
      expect(refusal(paid({ href: "http://example.com" })).problem).toMatch(/https/);
      expect(refusal(paid({ href: "//example.com" })).problem).toMatch(/https/);
      expect(refusal(paid({ label: "" })).problem).toMatch(/label/);
    });
  });
});
