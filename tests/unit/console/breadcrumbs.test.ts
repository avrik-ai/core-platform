// @vitest-environment node
/** Breadcrumbs (feature 007, task T049, FR-014): org › App › module or menu › page, for every route kind. */
import { describe, expect, it } from "vitest";

import { defineModule } from "../../../src/platform/module/define-module";
import { crumbsFor, type ShellData } from "../../../src/server/console/resolve";
import { buildRouteTable, matchRoute } from "../../../src/server/console/routes";
import { fakeModule } from "./helpers";

const notes = defineModule(fakeModule("notes"));
const table = buildRouteTable([notes]);
const shell = (inApp: boolean): ShellData => ({
  orgMode: "multi",
  org: { id: "o", slug: "demo", name: "Demo", logo: null, accent: null, base: "/demo" },
  app: { id: "a", slug: "sales", name: "Sales" },
  inApp,
  lastAppId: null,
  lastOrgId: null,
  user: { name: "Ada", email: "ada@example.com" },
  modules: [
    {
      id: "notes",
      label: "Notes",
      icon: () => null,
      items: [{ label: "Items", href: "/demo/sales/notes/items", current: false }],
    },
  ],
  admin: [],
  settings: [],
  homeTabs: null,
  moduleStates: { notes: "on" },
  orgModuleStates: { notes: "off" },
  canManageLicense: false,
  licenseTerms: {},
  licenseNotices: [],
  tamper: null,
  crumbs: [],
  title: "",
});
const crumbs = (path: string, title: string, inApp = true) =>
  crumbsFor(matchRoute(table, path.split("/").filter(Boolean)), shell(inApp), title);

describe("crumbsFor", () => {
  it("puts a module page under its org, App and module, with the module linking to its first page", () => {
    expect(crumbs("/demo/sales/notes/items/7", "Item 7")).toEqual([
      { label: "Demo", href: "/demo" },
      { label: "Sales", href: "/demo/sales/home" },
      { label: "Notes", href: "/demo/sales/notes/items" },
      { label: "Item 7" },
    ]);
  });

  it("names the App home and its dashboards Home", () => {
    expect(crumbs("/demo/sales/home/notes", "Notes").map((crumb) => crumb.label)).toEqual([
      "Demo",
      "Sales",
      "Home",
      "Notes",
    ]);
  });

  it("links App settings to the settings page", () => {
    expect(crumbs("/demo/sales/settings/members", "Members")[2]).toEqual({
      label: "Settings",
      href: "/demo/sales/settings",
    });
  });

  it("shows Settings and Admin levels as text, with no App on org-level pages", () => {
    expect(crumbs("/demo/settings/profile", "Profile", false)).toEqual([
      { label: "Demo", href: "/demo" },
      { label: "Settings" },
      { label: "Profile" },
    ]);
    expect(crumbs("/demo/admin/org/users", "Users", false)).toEqual([
      { label: "Demo", href: "/demo" },
      { label: "Admin" },
      { label: "Organization" },
      { label: "Users" },
    ]);
    expect(crumbs("/demo/admin/m/notes/retention", "Retention", false).map((crumb) => crumb.label)).toEqual([
      "Demo",
      "Admin",
      "Notes",
      "Retention",
    ]);
  });
});
