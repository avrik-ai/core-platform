// @vitest-environment node
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineModule } from "../../../src/platform/module/define-module";
import {
  ADMIN_MENU,
  buildRouteTable,
  matchRoute,
  RESERVED_APP_SLUGS,
  reservedOrgSlugs,
  SETTINGS_MENU,
  SINGLE_ORG,
  singleOrgReservedAppSlugs,
} from "../../../src/server/console/routes";
import { appFor, fakeModule } from "./helpers";

const settings = { label: "Notes", schema: z.object({}), defaults: {} };
const notes = defineModule(fakeModule("notes", { app: appFor("notes", { settings }) }));
const table = buildRouteTable([notes]);
const at = (path: string) => matchRoute(table, path.split("/").filter(Boolean));

describe("the menus (contracts/shell.md)", () => {
  it("has the six Settings items at their org-relative addresses", () => {
    expect(SETTINGS_MENU.map((item) => [item.label, item.path])).toEqual([
      ["Profile", "profile"],
      ["Preferences", "preferences"],
      ["Account security", "security"],
      ["Personal API tokens", "tokens"],
      ["My access", "access"],
      ["Organization", "organization"],
    ]);
  });

  it("has every Admin item of the Navigation table with its group, address and action", () => {
    expect(ADMIN_MENU.map((item) => [item.group, item.label, item.path, item.action, item.provided])).toEqual([
      ["General Settings", "General", "general", "platform:settings:manage", true],
      ["General Settings", "License and modules", "general/license", "platform:license:manage", true],
      ["Organization", "Org tenant", "org/tenant", "platform:org:manage", true],
      ["Organization", "Users", "org/users", "platform:user:manage", true],
      ["Organization", "Teams", "org/teams", "platform:team:manage", true],
      ["Organization", "Apps", "org/apps", "platform:app:manage", true],
      ["Organization", "Service accounts and API keys", "org/service-accounts", "platform:apikey:manage", true],
      ["Security", "Roles", "security/roles", "platform:role:read", true],
      ["Security", "Policies", "security/policies", "platform:policy:manage", true],
      ["Security", "Policy simulator", "security/simulator", "platform:policy:read", true],
      ["Security", "Authentication", "security/authentication", "platform:auth:manage", false],
      ["Security", "Audit log", "security/audit", "platform:audit:read", true],
      ["Cloud Settings", "Cloud accounts", "cloud/accounts", "platform:cloudaccount:read", true],
      ["Cloud Settings", "Connection setup", "cloud/setup", "platform:cloudaccount:manage", true],
    ]);
    expect(ADMIN_MENU.filter((item) => item.requires === "cloud").map((item) => item.path)).toEqual([
      "cloud/accounts",
      "cloud/setup",
    ]);
  });
});

describe("matchRoute (research R4)", () => {
  it("matches the root, org home and identity paths", () => {
    expect(at("/")).toMatchObject({ kind: "root" });
    expect(at("/demo")).toMatchObject({ kind: "org-home", org: "demo" });
    expect(at("/sign-in")).toMatchObject({ kind: "identity", screen: "sign-in" });
    expect(at("/invite/abc")).toMatchObject({ kind: "identity", screen: "invite", params: { token: "abc" } });
    expect(at("/orgs/new")).toMatchObject({ kind: "identity", screen: "create-org" });
  });

  it("matches Settings and provided Admin items, and not later-feature items", () => {
    expect(at("/demo/settings/profile")).toMatchObject({ kind: "settings", org: "demo", item: { path: "profile" } });
    expect(at("/demo/admin/org/users")).toMatchObject({ kind: "admin", item: { action: "platform:user:manage" } });
    expect(at("/demo/admin/general")).toMatchObject({ kind: "admin", item: { label: "General" } });
    expect(at("/demo/admin/security/audit")).toMatchObject({ kind: "admin", item: { label: "Audit log" } });
    expect(at("/demo/admin/security/authentication")).toEqual({ kind: "not-found" });
    expect(at("/demo/settings/nope")).toEqual({ kind: "not-found" });
  });

  it("serves the Cloud Settings items only in a console given cloud accounts (feature 006)", () => {
    expect(at("/demo/admin/cloud/accounts")).toEqual({ kind: "not-found" });
    expect(table.routes.some((route) => route.address.includes("/admin/cloud/"))).toBe(false);
    const withCloud = buildRouteTable([notes], { cloud: true });
    const cloudAt = (path: string) => matchRoute(withCloud, path.split("/").filter(Boolean));
    expect(cloudAt("/demo/admin/cloud/accounts")).toMatchObject({
      kind: "admin",
      item: { action: "platform:cloudaccount:read" },
    });
    expect(cloudAt("/demo/admin/cloud/setup")).toMatchObject({
      kind: "admin",
      item: { action: "platform:cloudaccount:manage" },
    });
    expect(
      withCloud.routes.filter((route) => route.address.includes("/admin/cloud/")).map((route) => route.at),
    ).toEqual(["org", "org"]);
  });

  it("matches App pages: home, dashboards, settings tabs and module pages", () => {
    expect(at("/demo/sales")).toMatchObject({ kind: "app-root", org: "demo", app: "sales" });
    expect(at("/demo/sales/home")).toMatchObject({ kind: "app-home" });
    expect(at("/demo/sales/home/notes")).toMatchObject({ kind: "dashboard", module: notes });
    expect(at("/demo/sales/settings")).toMatchObject({ kind: "app-settings", tab: "general" });
    expect(at("/demo/sales/settings/members")).toMatchObject({ kind: "app-settings", tab: "members" });
    expect(at("/demo/sales/settings/notes")).toMatchObject({ kind: "app-settings", tab: "module:notes" });
    expect(at("/demo/sales/notes/items/7")).toMatchObject({
      kind: "module-page",
      module: notes,
      page: { source: "items/[id]" },
      params: { id: "7" },
    });
    expect(at("/demo/sales/notes/items/new")).toMatchObject({ page: { source: "items/new" } });
    expect(at("/demo/sales/notes")).toMatchObject({ kind: "module-root", module: notes });
  });

  it("matches module Admin items under /admin/m/{module}", () => {
    expect(at("/demo/admin/m/notes/retention")).toMatchObject({
      kind: "module-admin",
      module: notes,
      item: { label: "Retention" },
    });
  });

  it("is not found for unknown modules, pages, tabs and dashboards", () => {
    expect(at("/demo/sales/tasks/x")).toEqual({ kind: "not-found" });
    expect(at("/demo/sales/notes/nope")).toEqual({ kind: "not-found" });
    expect(at("/demo/sales/settings/tasks")).toEqual({ kind: "not-found" });
    expect(at("/demo/sales/home/tasks")).toEqual({ kind: "not-found" });
    expect(at("/demo/admin/m/tasks/retention")).toEqual({ kind: "not-found" });
  });

  it("is not found for a module without a dashboard", () => {
    const quiet = defineModule({ ...fakeModule("quiet"), dashboard: undefined });
    expect(matchRoute(buildRouteTable([quiet]), ["demo", "sales", "home", "quiet"])).toEqual({ kind: "not-found" });
  });
});

describe("buildRouteTable", () => {
  it("lists every route with its action and where it's checked, for the authorization matrix", () => {
    const routes = table.routes;
    expect(routes).toContainEqual(
      expect.objectContaining({
        kind: "module-page",
        address: "/{org}/{app}/notes/items/[id]",
        action: "notes:item:read",
        at: "app",
      }),
    );
    expect(routes).toContainEqual(
      expect.objectContaining({
        kind: "dashboard",
        address: "/{org}/{app}/home/notes",
        action: "notes:item:read",
        at: "app",
      }),
    );
    expect(routes).toContainEqual(
      expect.objectContaining({ kind: "module-admin", address: "/{org}/admin/m/notes/retention", at: "org" }),
    );
    expect(routes).toContainEqual(
      expect.objectContaining({ kind: "admin", address: "/{org}/admin/org/users", action: "platform:user:manage" }),
    );
    expect(routes).toContainEqual(
      expect.objectContaining({
        kind: "app-settings",
        address: "/{org}/{app}/settings/notes",
        action: "platform:app:read",
      }),
    );
    expect(routes.filter((route) => route.kind === "settings")).toHaveLength(6);
    expect(routes.some((route) => route.address === "/{org}/admin/security/audit")).toBe(true);
    expect(routes.some((route) => route.address === "/{org}/admin/security/authentication")).toBe(false);
  });

  it("refuses two modules with the same id", () => {
    expect(() => buildRouteTable([notes, defineModule(fakeModule("notes"))])).toThrow(/notes/);
  });
});

describe("reserved names", () => {
  it("reserves every identity path's first segment, api, orgs and _next for org slugs, plus extras", () => {
    const reserved = reservedOrgSlugs(["brand"]);
    for (const slug of ["sign-in", "sign-up", "verify-email", "forgot-password", "reset-password", "no-org"]) {
      expect(reserved).toContain(slug);
    }
    for (const slug of ["no-org", "invite", "orgs", "api", "_next", "brand"]) expect(reserved).toContain(slug);
  });

  it("reserves the shell's org-level segments for App slugs", () => {
    expect([...RESERVED_APP_SLUGS]).toEqual(["settings", "admin", "deletion"]);
  });
});

describe("a single-org installation's addresses (feature 013, research R3)", () => {
  const single = buildRouteTable([notes], { orgMode: "single" });
  const atSingle = (path: string) => matchRoute(single, path.split("/").filter(Boolean), "single");

  it("parses addresses without the org, filling in SINGLE_ORG", () => {
    expect(atSingle("/")).toEqual({ kind: "org-home", org: SINGLE_ORG });
    expect(atSingle("/settings/profile")).toMatchObject({
      kind: "settings",
      org: SINGLE_ORG,
      item: { path: "profile" },
    });
    expect(atSingle("/admin/general")).toMatchObject({ kind: "admin", org: SINGLE_ORG, item: { path: "general" } });
    expect(atSingle("/sales")).toEqual({ kind: "app-root", org: SINGLE_ORG, app: "sales" });
    expect(atSingle("/sales/home")).toEqual({ kind: "app-home", org: SINGLE_ORG, app: "sales" });
    expect(atSingle("/sales/notes/items")).toMatchObject({ kind: "module-page", org: SINGLE_ORG, app: "sales" });
    expect(atSingle("/sales/settings/members")).toMatchObject({ kind: "app-settings", app: "sales", tab: "members" });
  });

  it("keeps the identity pages, and serves no org creation or deletion", () => {
    expect(atSingle("/sign-in")).toMatchObject({ kind: "identity", screen: "sign-in" });
    expect(atSingle("/invite/abc")).toMatchObject({ kind: "identity", screen: "invite", params: { token: "abc" } });
    expect(atSingle("/orgs/new")).toEqual({ kind: "not-found" });
    expect(atSingle("/orgs/1/deletion")).toEqual({ kind: "not-found" });
    expect(atSingle("/deletion")).toEqual({ kind: "not-found" });
  });

  it("lists addresses without the org, and no create-org page", () => {
    const addresses = single.routes.map((route) => route.address);
    expect(addresses).toContain("/admin/general");
    expect(addresses).toContain("/{app}/home");
    expect(addresses).toContain("/settings/profile");
    expect(addresses).not.toContain("/orgs/new");
    expect(addresses.some((address) => address.startsWith("/{org}"))).toBe(false);
  });

  it("reserves every top-level address for App slugs", () => {
    const reserved = singleOrgReservedAppSlugs(["docs"]);
    for (const slug of ["sign-in", "sign-up", "invite", "no-org", "orgs", "api", "_next", "docs"]) {
      expect(reserved).toContain(slug);
    }
  });

  it("leaves multi-org addresses as they are", () => {
    expect(at("/demo/admin/general")).toMatchObject({ kind: "admin", org: "demo" });
    expect(table.routes.map((route) => route.address)).toContain("/{org}/admin/general");
  });
});
