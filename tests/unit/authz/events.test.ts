// @vitest-environment node
/**
 * The checks made when a module event is recorded (feature 011, research R6, FR-010 to FR-012). The shared fixtures
 * repeat these through Go and Python; this pins each reason and the order they're checked in.
 */
import { describe, expect, it } from "vitest";

import { defineModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import { type EventInput, type EventView, eventProblem } from "../../../src/server/authz/events.ts";
import { buildDefinition } from "../../../src/server/authz/schema.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const APP = "00000000-0000-4000-8000-0000000000a1";
const OFF = "00000000-0000-4000-8000-0000000000a2";
const GONE = "00000000-0000-4000-8000-0000000000a3";
const OTHER_ORG_APP = "00000000-0000-4000-8000-0000000000b1";

const definition = buildDefinition([
  defineModuleAuthorization({
    id: "notes",
    version: "1.0.0",
    label: "Notes",
    resourceTypes: {
      Note: { label: "Note", description: "A note." },
      Folder: { label: "Folder", description: "A folder.", scope: "org-or-app" },
    },
    actions: { "notes:note:read": { label: "Read", description: "Read.", resourceType: "Note", level: "read" } },
    events: {
      "notes:note:export": { label: "Exported", description: "Exported.", resourceType: ["Note", "Folder"] },
      "notes:sync:run": { label: "Synced", description: "Synced." },
    },
  }),
  defineModuleAuthorization({
    id: "billing",
    version: "1.0.0",
    label: "Billing",
    resourceTypes: {},
    actions: {},
    events: { "billing:invoice:send": { label: "Sent", description: "Sent." } },
    license: { required: true },
  }),
]);

const view: EventView = {
  apps: new Set([APP, OFF, GONE]),
  disabledApps: new Set([GONE]),
  appModules: new Map([
    [APP, new Set(["notes", "billing"])],
    [OFF, new Set<string>()],
  ]),
};

const note = (appId: string | null = APP) => ({ type: "notes::Note", id: "n1", appId });
const base: EventInput = {
  org: ORG,
  callerOrg: ORG,
  credentialApp: null,
  requestApp: null,
  app: null,
  boundModule: null,
  action: "notes:note:export",
  resource: note(),
  details: { length: 12 },
};
const reason = (input: Partial<EventInput>) => {
  const result = eventProblem(definition, view, { ...base, ...input });
  return "reason" in result ? result.reason : null;
};

describe("module event checks", () => {
  it("records a declared event with its module, org, App and sorted details", () => {
    expect(eventProblem(definition, view, { ...base, details: { b: 1, a: 2 } })).toEqual({
      module: "notes",
      org: ORG,
      appId: APP,
      details: { a: 2, b: 1 },
      canonical: '{"a":2,"b":1}',
    });
  });

  it("needs an org without a caller, and the caller's org with one", () => {
    expect(reason({ callerOrg: undefined, org: null })).toBe("an org is required without a caller");
    expect(reason({ callerOrg: undefined })).toBeNull();
    expect(reason({ org: "00000000-0000-4000-8000-000000000002" })).toBe("the caller is in another org");
    expect(reason({ org: null })).toBeNull();
  });

  it("refuses undeclared events, actions, and another module's events in a bound access", () => {
    expect(reason({ action: "notes:note:delete" })).toBe("notes:note:delete isn't a declared event");
    expect(reason({ action: "notes:note:read" })).toBe("notes:note:read isn't a declared event");
    expect(reason({ boundModule: "billing" })).toBe("notes:note:export isn't an event of module billing");
    expect(reason({ boundModule: "notes" })).toBeNull();
  });

  it("checks the resource against the event's types and their scope", () => {
    expect(reason({ resource: undefined })).toBe("notes:note:export needs a resource");
    expect(reason({ action: "notes:sync:run" })).toBe("notes::Note isn't a resource type of notes:sync:run");
    expect(reason({ resource: { type: "sales::Note", id: "x", appId: APP } })).toBe(
      "sales::Note isn't a resource type of notes:note:export",
    );
    expect(reason({ resource: note(null) })).toBe("notes::Note needs an App");
    expect(reason({ resource: { type: "notes::Folder", id: "f", appId: null } })).toBeNull();
  });

  it("keeps the event in the request's App, the org's live Apps and the credential's App", () => {
    expect(reason({ requestApp: OFF })).toBe("the resource is in another App");
    expect(reason({ app: OFF })).toBe("the resource is in another App");
    expect(reason({ requestApp: APP, app: APP })).toBeNull();
    expect(reason({ resource: note(OTHER_ORG_APP) })).toBe("the App isn't in the org");
    expect(reason({ resource: note(GONE) })).toBe("the App isn't in the org");
    expect(reason({ credentialApp: OFF })).toBe("the credential is limited to another App");
    expect(reason({ credentialApp: APP })).toBeNull();
  });

  it("refuses a module that's off in the App, but not org-level events or closed paid gates", () => {
    expect(reason({ resource: note(OFF) })).toBe("the module is off in the App");
    expect(reason({ action: "notes:sync:run", resource: undefined, app: OFF })).toBe("the module is off in the App");
    expect(reason({ action: "notes:sync:run", resource: undefined })).toBeNull();
    expect(reason({ resource: { type: "notes::Folder", id: "f", appId: null } })).toBeNull();
    // Billing is paid; the view has no entitlement for it, and recording still works where it's on.
    expect(reason({ action: "billing:invoice:send", resource: undefined, app: APP })).toBeNull();
  });

  it("uses the request's App scope for events about no resource", () => {
    const result = eventProblem(definition, view, {
      ...base,
      action: "notes:sync:run",
      resource: undefined,
      requestApp: APP,
    });
    expect("appId" in result && result.appId).toBe(APP);
  });

  it("checks details last", () => {
    expect(reason({ details: { apiKey: "x" } })).toBe("details.apiKey: the name looks like a secret");
    expect(reason({ resource: note(OFF), details: { apiKey: "x" } })).toBe("the module is off in the App");
  });
});
