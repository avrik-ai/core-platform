/**
 * Mock data for the playground's console page (feature 007, T081): one org with two Apps, the Notes module's
 * navigation and views, and the Admin and Settings menus as a full administrator would see them. Nothing here is
 * fetched; the links stay inside the playground.
 */
import type { HomeTab, PaletteItem } from "@avrik/core-platform/platform";

export type ConsoleView = "notes" | "settings";

export const CONSOLE_VIEWS: ConsoleView[] = ["notes", "settings"];

export const consoleOrg = { id: "org-demo", slug: "demo", name: "Demo" };
export const consoleApps = [
  { id: "app-sales", slug: "sales", name: "Sales" },
  { id: "app-support", slug: "support", name: "Support" },
];
export const consoleOrgs = [consoleOrg, { id: "org-acme", slug: "acme", name: "Acme" }];
export const consoleUser = { name: "Ada Admin", email: "admin@example.com", image: null };

const href = (view: ConsoleView) => (view === "notes" ? "/console" : `/console?view=${view}`);

export function notesNav(view: ConsoleView) {
  return [
    { label: "Notes", href: href("notes"), current: view === "notes" },
    { label: "Notebooks", href: "/console?view=notes#notebooks", current: false },
  ];
}

export const adminGroups = [
  {
    group: "Organization",
    items: [
      { label: "Users", href: "/screens/users", current: false },
      { label: "Teams", href: "/screens#teams", current: false },
      { label: "Apps", href: "/screens#apps", current: false },
    ],
  },
  {
    group: "Security",
    items: [
      { label: "Roles", href: "/screens#roles", current: false },
      { label: "Audit log", href: "/screens/audit-log", current: false },
    ],
  },
];

export function settingsNav(view: ConsoleView) {
  return [
    { label: "Profile", href: "/screens#profile", current: false },
    { label: "Preferences", href: "/screens#preferences", current: false },
    { label: "App settings: Notes", href: href("settings"), current: view === "settings" },
  ];
}

export function crumbs(view: ConsoleView) {
  return view === "settings"
    ? [{ label: "Sales", href: "/console" }, { label: "App settings" }, { label: "Notes" }]
    : [{ label: "Sales", href: "/console" }, { label: "Notes" }];
}

export const paletteItems: PaletteItem[] = [
  { group: "Pages", label: "Notes", href: "/console" },
  { group: "Pages", label: "App settings: Notes", href: "/console?view=settings" },
  { group: "Admin", label: "Users", href: "/screens/users" },
  { group: "Admin", label: "Audit log", href: "/screens/audit-log" },
];

/** The Apps and orgs the palette would load from the API in a real console. */
export const paletteTargets = {
  apps: consoleApps.map((app) => ({ group: "Apps", label: app.name, href: `/console?app=${app.slug}` })),
  orgs: consoleOrgs.map((org) => ({ group: "Organizations", label: org.name, href: `/console?org=${org.slug}` })),
};

export const homeTabs: HomeTab[] = [
  { label: "Overview", href: "/console?tab=overview", current: false, module: null },
  { label: "Notes", href: "/console", current: true, module: "notes" },
];

export const notes = [
  { id: "n1", title: "Quarterly pipeline review", notebook: "Planning", visibility: "App", createdAt: "2026-11-02" },
  { id: "n2", title: "Renewal call: Northwind", notebook: "Accounts", visibility: "Private", createdAt: "2026-11-04" },
  {
    id: "n3",
    title: "Pricing questions to follow up",
    notebook: "Accounts",
    visibility: "App",
    createdAt: "2026-11-06",
  },
  { id: "n4", title: "Onboarding checklist draft", notebook: "Planning", visibility: "App", createdAt: "2026-11-07" },
];

export const noteSeries = [
  { day: "Nov 1", notes: 2 },
  { day: "Nov 2", notes: 5 },
  { day: "Nov 3", notes: 3 },
  { day: "Nov 4", notes: 6 },
  { day: "Nov 5", notes: 4 },
  { day: "Nov 6", notes: 7 },
  { day: "Nov 7", notes: 5 },
];

export const notebooks = [
  { id: "b1", name: "Planning", notes: 2 },
  { id: "b2", name: "Accounts", notes: 2 },
];

export const notesSettings = { defaultNotebook: "Planning", retentionDays: 365 };
