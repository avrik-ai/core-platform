// @vitest-environment node
/**
 * Extension actions in the definition (feature 012, task T005, research R3): signed extensions may declare
 * `platform:` actions, which join the built-in roles they name; Org Owner and Org Admin get them through their
 * "everything" rules; clashes and unknown roles are refused; product modules still can't use `platform:`.
 */
import { describe, expect, it } from "vitest";

import { defineModuleAuthorization } from "../../../src/server/authz/declarations";
import { buildDefinition } from "../../../src/server/authz/schema";
import { defineExtension } from "../../../src/server/extensions/define-extension";
import type { ExtensionActionDeclaration } from "../../../src/server/extensions/types";
import { testCertificate } from "../../extensions/certificates";

const action = (use: ExtensionActionDeclaration["use"], roles?: string[]): ExtensionActionDeclaration => ({
  label: "Thing",
  description: "A thing.",
  resourceType: "Org",
  level: use === "read" ? "read" : "admin",
  use,
  ...(roles ? { roles } : {}),
});

const extension = (actions: Record<string, ExtensionActionDeclaration>, id = "acme") =>
  defineExtension({
    id,
    version: "1.0.0",
    certificate: testCertificate({ id, features: ["acme-plus"] }),
    authorization: { actions },
  });

describe("buildDefinition with extensions", () => {
  it("adds platform actions with their feature and use, and joins the named roles", () => {
    const definition = buildDefinition(
      [],
      [
        extension({
          "platform:acme:read": action("read", ["security-admin", "auditor"]),
          "platform:acme:manage": action("change", ["security-admin"]),
        }),
      ],
    );
    expect(definition.actions.get("platform:acme:read")).toMatchObject({
      module: "platform",
      extension: { id: "acme", feature: "acme-plus", use: "read" },
    });
    const roles = definition.modules.get("platform")?.builtInRoles ?? {};
    expect(roles["security-admin"]?.actions).toEqual(
      expect.arrayContaining(["platform:acme:read", "platform:acme:manage"]),
    );
    expect(roles.auditor?.actions).toContain("platform:acme:read");
    expect(roles.auditor?.actions).not.toContain("platform:acme:manage");
    // Org Owner and Org Admin have "everything" rules, so they need no change.
    expect(roles["org-owner"]?.allExcept).toEqual([]);
    expect(roles["org-owner"]?.actions).toEqual([]);
  });

  it("refuses an action the platform or another extension declares, naming both", () => {
    expect(() => buildDefinition([], [extension({ "platform:role:read": action("read") })])).toThrow(
      'extension "acme": the action "platform:role:read" is also declared by the platform',
    );
    expect(() =>
      buildDefinition(
        [],
        [
          extension({ "platform:acme:read": action("read") }),
          extension({ "platform:acme:read": action("read") }, "beta"),
        ],
      ),
    ).toThrow('extension "beta": the action "platform:acme:read" is also declared by the extension "acme"');
  });

  it("refuses an unknown built-in role", () => {
    expect(() => buildDefinition([], [extension({ "platform:acme:read": action("read", ["wizard"]) })])).toThrow(
      'the action "platform:acme:read" names the built-in role "wizard", which the platform doesn\'t declare',
    );
  });

  it("still refuses platform actions from a product module", () => {
    const module = defineModuleAuthorization({
      id: "notes",
      version: "1.0.0",
      label: "Notes",
      resourceTypes: { Note: { label: "Note", description: "A note." } },
      actions: { "platform:note:read": { label: "Read", description: "Read.", resourceType: "Note", level: "read" } },
    });
    expect(() => buildDefinition([module])).toThrow(/must be named "notes:<type>:<verb>"/);
  });

  it("leaves the platform's declaration unchanged without extensions", () => {
    const before = buildDefinition([]);
    buildDefinition([], [extension({ "platform:acme:read": action("read", ["security-admin"]) })]);
    const after = buildDefinition([]);
    expect(after.actions.has("platform:acme:read")).toBe(false);
    expect(after.modules.get("platform")?.builtInRoles["security-admin"]?.actions).toEqual(
      before.modules.get("platform")?.builtInRoles["security-admin"]?.actions,
    );
  });
});
