/**
 * Shared module event cases (feature 011, research R11). The fixtures test writes them, with the TypeScript results,
 * to go/authz/testdata/events.json; go/authz/events_test.go and python/tests/test_events_parity.py check the same
 * file. They cover every reason a backend can give, so a change to the rules in one language shows up in all three.
 *
 * Backends have no request App and no bound module, so those reasons are covered by tests/unit/authz/events.test.ts.
 */
import { defineModuleAuthorization, type ModuleAuthorization } from "../../src/server/authz/declarations.ts";
import { type EventInput, eventProblem, eventView } from "../../src/server/authz/events.ts";
import type { AuthzDefinition } from "../../src/server/authz/schema.ts";
import { type AuthzBundle, bundleEvents, bundleResourceTypes, indexBundle } from "../../src/server/authz/snapshot.ts";
import { scenarioBundle, scenarioIds } from "./fixtures.ts";
import type { Scenario } from "./scenarios.ts";

export const ledgerModule: ModuleAuthorization = defineModuleAuthorization({
  id: "ledger",
  version: "1.0.0",
  label: "Ledger",
  resourceTypes: {
    Entry: { label: "Entry", description: "A ledger entry." },
    Book: { label: "Book", description: "A ledger book, for one App or the whole org.", scope: "org-or-app" },
  },
  actions: {
    "ledger:entry:read": { label: "View entries", description: "Open entries.", resourceType: "Entry", level: "read" },
  },
  events: {
    "ledger:entry:export": { label: "Entry exported", description: "An entry was exported.", resourceType: "Entry" },
    "ledger:book:close": { label: "Book closed", description: "A book was closed.", resourceType: "Book" },
    "ledger:entry:share": {
      label: "Shared",
      description: "An entry or book was shared.",
      resourceType: ["Entry", "Book"],
    },
    "ledger:sync:run": { label: "Sync ran", description: "A sync ran." },
  },
});

/** A paid module: the bundle holds no entitlement for it, and its events still record (FR-011). */
export const vaultModule: ModuleAuthorization = defineModuleAuthorization({
  id: "vault",
  version: "1.0.0",
  label: "Vault",
  resourceTypes: {},
  actions: {},
  events: { "vault:box:seal": { label: "Box sealed", description: "A box was sealed." } },
  license: { required: true },
});

/** Apps: "on" has both modules, "off" has neither, "gone" was removed. */
const SCENARIO: Scenario = {
  name: "module events",
  covers: [],
  sets: {},
  roles: {},
  assignments: [],
  apps: ["on", "off", "gone"],
  disabled: { apps: ["gone"] },
  requests: [],
};
const app = scenarioIds(SCENARIO).app;

export function eventsBundle(definition: AuthzDefinition): AuthzBundle {
  const bundle = scenarioBundle(definition, SCENARIO);
  bundle.appModules = Object.fromEntries(
    [
      [app("on"), ["ledger", "vault"]],
      [app("off"), []],
    ].sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
  bundle.paidModules = ["vault"];
  bundle.entitlements = {};
  bundle.resourceTypes = bundleResourceTypes(definition);
  bundle.events = bundleEvents(definition);
  return bundle;
}

type Caller = { org: string; app?: string } | null;
type FixtureEvent = {
  org?: string;
  app?: string;
  action: string;
  resource?: { type: string; id: string; app?: string };
  details?: unknown;
};
export type EventCase = { name: string; caller: Caller; event: FixtureEvent };

const jwt = (header: object) =>
  `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from('{"sub":"u"}').toString("base64url")}.c2ln`;

/** The cases, given the bundle's ids. */
export function eventCases(bundle: AuthzBundle): EventCase[] {
  const org = bundle.org;
  const caller: Caller = { org };
  const entry = (key = "on") => ({ type: "ledger::Entry", id: "e1", app: app(key) });
  const book = { type: "ledger::Book", id: "b1" };
  const ok = (name: string, event: Partial<FixtureEvent>, who: Caller = caller): EventCase => ({
    name,
    caller: who,
    event: { action: "ledger:entry:export", resource: entry(), details: { rows: 1 }, ...event },
  });
  const KEY = `acp_abcd1234_${"A".repeat(32)}`;
  return [
    ok("a caller records an App event", {}),
    ok("details are optional", { details: undefined }),
    ok("the backend records on its own with an org", { org }, null),
    ok("the backend needs an org on its own", { org: undefined }, null),
    ok("an explicit org must be the caller's", { org: "00000000-0000-4000-8000-00000000ffff" }),
    ok("an explicit org equal to the caller's", { org }),
    ok(
      "an org given without a caller, for an event about no resource",
      {
        org,
        action: "ledger:sync:run",
        resource: undefined,
        app: app("on"),
      },
      null,
    ),
    ok("an undeclared event", { action: "ledger:entry:delete" }),
    ok("an action is not an event", { action: "ledger:entry:read" }),
    ok("another module's prefix", { action: "other:entry:export" }),
    ok("an event about no resource", { action: "ledger:sync:run", resource: undefined, app: app("on") }),
    ok("an org-level event about no resource", { action: "ledger:sync:run", resource: undefined }),
    ok("a resource where the event has none", { action: "ledger:sync:run" }),
    ok("an event that needs a resource", { resource: undefined }),
    ok("a resource type the event doesn't name", { resource: { type: "ledger::Book", id: "b1", app: app("on") } }),
    ok("an event naming two types", { action: "ledger:entry:share", resource: book }),
    ok("an App-scoped resource without its App", { resource: { type: "ledger::Entry", id: "e1" } }),
    ok("an org-level resource", { action: "ledger:book:close", resource: book }),
    ok("an org-or-app resource in an App", { action: "ledger:book:close", resource: { ...book, app: app("on") } }),
    ok("an explicit App equal to the resource's", { app: app("on") }),
    ok("an explicit App different from the resource's", { app: app("off") }),
    ok("an App outside the org", { resource: { ...entry(), app: "00000000-0000-4000-8000-00000000aaaa" } }),
    ok("a removed App", { resource: entry("gone") }),
    ok("a credential limited to the event's App", {}, { org, app: app("on") }),
    ok("a credential limited to another App", {}, { org, app: app("off") }),
    ok(
      "a credential limited to an App, for an org-level event",
      { action: "ledger:book:close", resource: book },
      {
        org,
        app: app("on"),
      },
    ),
    ok("the module is off in the App", { resource: entry("off") }),
    ok("the module is off, for an event about no resource", {
      action: "ledger:sync:run",
      resource: undefined,
      app: app("off"),
    }),
    ok("a paid module without an entitlement still records", {
      action: "vault:box:seal",
      resource: undefined,
      app: app("on"),
    }),
    ok("details that aren't an object", { details: "text" }),
    ok("details that are a list", { details: [1, 2] }),
    ok("details of exactly 16384 bytes", { details: { a: "x".repeat(16_384 - 8) } }),
    ok("details of 16385 bytes", { details: { a: "x".repeat(16_385 - 8) } }),
    ok("multi-byte details at the limit", { details: { a: "é".repeat(8_188) } }),
    ok("multi-byte details over the limit", { details: { a: "é".repeat(8_189) } }),
    ok("details five levels deep", { details: { a: { b: { c: { d: [1] } } } } }),
    ok("details six levels deep", { details: { a: { b: { c: { d: { e: [1] } } } } } }),
    ok("a 100-character field name", { details: { ["n".repeat(100)]: 1 } }),
    ok("a 101-character field name", { details: { q: { ["n".repeat(101)]: 1 } } }),
    ok("an empty field name", { details: { "": 1 } }),
    ok("a password field", { details: { password: "x" } }),
    ok("an apiKey field", { details: { query: { apiKey: "x" } } }),
    ok("a snake_case secret field", { details: { client_secret: "x" } }),
    ok("a tokenHash field", { details: { tokenHash: "x" } }),
    ok("a credentials field", { details: { credentials: "x" } }),
    ok("ids and counts are kept", { details: { keyId: "k", tokenId: "t", keys_count: 2, monkey: true } }),
    ok("an API key value", { details: { note: KEY } }),
    ok("a backend credential inside text", { details: { list: ["ok", `Bearer acb_abcd1234_${"b".repeat(32)}.`] } }),
    ok("a SCIM token value", { details: { v: `scim_abcd1234_${"9".repeat(32)}` } }),
    ok("a signed token value", { details: { v: `Authorization: Bearer ${jwt({ alg: "EdDSA", kid: "k" })}` } }),
    ok("a private key block", { details: { v: "-----BEGIN RSA PRIVATE KEY-----\nMIIE" } }),
    ok("look-alikes are kept", {
      details: {
        a: `acp_abcd1234_${"A".repeat(31)}`,
        b: `xacp_abcd1234_${"A".repeat(32)}`,
        c: "www.example.com",
        d: jwt({ typ: "JWT" }),
        e: "-----BEGIN PUBLIC KEY-----",
      },
    }),
    ok("the first problem in sorted key order", { details: { zeta: KEY, alpha: { password: "x" } } }),
    ok("keys sort by code point", { details: { "😀token": 1, "｡token": 2 } }),
    ok("integer-like keys sort as strings", { details: { "10": 1, "9": 2, b: { "2": true, "11": false } } }),
    ok("the canonical form sorts keys at every level", {
      details: { b: [{ y: 1, x: 2 }], a: { d: "é", c: null }, n: 1.5, t: true },
    }),
    ok("checks come before details", { resource: entry("off"), details: { password: "x" } }),
  ];
}

export type EventResult =
  | { ok: true; module: string; org: string; app: string; canonical: string }
  | { ok: false; reason: string };

/** The TypeScript result for a case: what the backends must also give. */
export function eventResult(definition: AuthzDefinition, bundle: AuthzBundle, item: EventCase): EventResult {
  const input: EventInput = {
    org: item.event.org ?? null,
    callerOrg: item.caller ? item.caller.org : undefined,
    credentialApp: item.caller?.app ?? null,
    requestApp: null,
    app: item.event.app ?? null,
    boundModule: null,
    action: item.event.action,
    resource: item.event.resource
      ? { type: item.event.resource.type, id: item.event.resource.id, appId: item.event.resource.app ?? null }
      : undefined,
    details: item.event.details,
  };
  const result = eventProblem(definition, eventView(indexBundle(bundle)), input);
  if ("reason" in result) return { ok: false, reason: result.reason };
  return {
    ok: true,
    module: result.module,
    org: result.org,
    app: result.appId ?? "",
    canonical: result.canonical,
  };
}

/** The file's content. */
export function buildEventFixtures(definition: AuthzDefinition) {
  const bundle = eventsBundle(definition);
  return {
    format: 1,
    note: "Generated by tests/db/authz/fixtures.test.ts from tests/authz/event-scenarios.ts. Regenerate with UPDATE_AUTHZ_FIXTURES=1.",
    bundle,
    cases: eventCases(bundle).map((item) => ({ ...item, result: eventResult(definition, bundle, item) })),
  };
}
