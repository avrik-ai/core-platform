// @vitest-environment node
/**
 * The reference console's route table, for the end-to-end tests (feature 007, research R18). Playwright runs specs in
 * plain Node, which can't load the console's server modules, so the list is kept in tests/console-e2e/routes.json and
 * this test fails when it's out of date. Regenerate with: UPDATE_CONSOLE_ROUTES=1 pnpm test tests/unit/console
 */
import { describe, expect, it } from "vitest";

import { exampleModules } from "../../../examples/console/modules";
import { identityProviders } from "../../../src/identity";
import { ADMIN_MENU, buildRouteTable, extensionAdminItems, SETTINGS_MENU } from "../../../src/server/console/routes";
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../../console-e2e/routes.json", import.meta.url);

describe("tests/console-e2e/routes.json", () => {
  it("matches the reference console's route table", () => {
    // The reference console has cloud accounts, single sign-on and SCIM (examples/console/console.ts).
    const extensions = identityProviders();
    const table = buildRouteTable(exampleModules, { cloud: true, extensions });
    const current = {
      routes: table.routes,
      settings: SETTINGS_MENU,
      admin: [
        ...ADMIN_MENU.map((item) => ({ ...item, provided: table.admin.includes(item) })),
        ...extensionAdminItems(extensions).map(({ extension, ...item }) => ({ ...item, requires: extension?.id })),
      ],
      modules: exampleModules.map((module) => ({
        id: module.id,
        label: module.label,
        licensed: module.license?.required === true,
        nav: module.nav.map((item) => ({ label: item.label, page: item.page, action: item.action })),
        admin: module.admin.map((item) => ({ label: item.label, path: item.source, action: item.action })),
        dashboard: module.dashboard ? { action: module.dashboard.action } : null,
      })),
    };
    const text = `${JSON.stringify(current, null, 2)}\n`;
    if (process.env.UPDATE_CONSOLE_ROUTES) writeFileSync(FILE, text);
    expect(readFileSync(FILE, "utf8")).toBe(text);
  });
});
