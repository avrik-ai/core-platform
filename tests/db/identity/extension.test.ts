/**
 * `identityProviders()` in a console: its actions and who holds them, and each feature's switch. A feature that's off
 * has no sign-in option, routes, Better Auth endpoints or Admin page, and what orgs set up for it stays stored.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { identityProviders } from "../../../src/identity/index.ts";
import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { authorizationMatrix, authorizeRequest, getSignInOptions } from "../../../src/server/index.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestConsole, FEATURE, fixtures, type TestConsole } from "./console.ts";
import { API, ssoHarness, ssoMember, ssoOrg } from "./harness.ts";
import { scimClient } from "./scim-client.ts";
import { scimOrg } from "./scim-org.ts";

const ACTIONS = ["platform:sso:read", "platform:sso:remove", "platform:sso:manage"];

/** The Admin menu's labels for the addresses the extension serves. */
function adminPages(setup: TestConsole): Record<string, string> {
  const extensions = consoleInternalsOf(setup.cp).extensions;
  return Object.fromEntries(extensions.flatMap((extension) => extension.admin.map((item) => [item.path, item.label])));
}

describe("identityProviders() in a console", () => {
  const database = migratedDatabase();
  let setup: TestConsole;
  beforeAll(async () => {
    setup = await createTestConsole(database());
    await setup.cp.start();
  });

  it("puts its actions in the authorization matrix", () => {
    const actions = new Set(authorizationMatrix(setup.cp.authz).map((entry) => entry.action));
    for (const action of ACTIONS) expect(actions).toContain(action);
  });

  it.each([
    ["platform:org-owner", ACTIONS],
    ["platform:org-admin", ACTIONS],
    // Changing and removing them are org-level changes: Security Admin only reads.
    ["platform:security-admin", ["platform:sso:read"]],
    ["platform:auditor", ["platform:sso:read"]],
    ["platform:user-admin", []],
  ])("gives %s the right actions, with no license", async (role, held) => {
    const make = fixtures(setup);
    const org = await make.org();
    const { person } = await make.person(org.id, role);
    const allowed: string[] = [];
    for (const action of ACTIONS) {
      const result = await authorizeRequest(
        setup.cp.authz,
        new Request(`${BASE_URL}/api/core-platform/v1/anything`, { headers: person.headers() }),
        action,
        { type: "platform::Org" },
      );
      if (!(result instanceof Response)) allowed.push(action);
    }
    expect(allowed).toEqual(held);
  });

  it("is a licensed feature only when the product makes it one", () => {
    expect(identityProviders()[0]?.feature).toBeNull();
    expect(identityProviders({ licensing: { feature: FEATURE } })[0]?.feature).toBe(FEATURE);
  });
});

describe("turning features off", () => {
  const database = migratedDatabase();
  // Set up while both were on.
  const harness = ssoHarness(database);
  let sso: Awaited<ReturnType<typeof ssoOrg>>;
  let scim: Awaited<ReturnType<typeof scimOrg>>;
  /** Someone with no password, in an org that doesn't require single sign-on. */
  let ssoOnly: string;
  beforeAll(async () => {
    sso = await ssoOrg(harness, { required: true });
    const open = await ssoOrg(harness);
    ssoOnly = `only@${open.domain}`;
    await ssoMember(harness, open, ssoOnly);
    scim = await scimOrg(harness);
    expect((await scim.client.createUser(scim.mail("ana"))).status).toBe(201);
  }, 120_000);

  /** Another console on the same database, as after a restart with other settings, and an admin signed in to it. */
  async function restarted(options: { sso: boolean; scim: boolean }) {
    const setup = await createTestConsole(database(), { ...options, trustedOrigins: [harness.oidc().origin] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup.cp.start();
    const warnings = warn.mock.calls.map(([line]) => String(line));
    warn.mockRestore();
    const make = fixtures(setup);
    const org = await make.org();
    const { person: admin } = await make.person(org.id, "platform:org-admin");
    const status = async (path: string) => (await admin.get(`${API}${path}`)).status;
    return {
      setup,
      warnings: warnings.filter((line) => line.includes("this console doesn't offer it")),
      routes: {
        domains: await status("/org/domains"),
        connections: await status("/org/sso/providers"),
        tokens: await status("/org/scim/tokens"),
      },
      signInOptions: getSignInOptions(setup.cp.auth).map((option) => option.label),
      ssoSignIn: (await browser(setup.cp).post("/sign-in/sso", { email: `x@${sso.domain}`, callbackURL: "/" })).status,
      scimSync: (await scimClient(setup.cp, scim.token).call("GET", "/Users")).status,
    };
  }

  it("offers both, and warns of nothing, with both on", async () => {
    const both = await restarted({ sso: true, scim: true });
    expect(both.routes).toEqual({ domains: 200, connections: 200, tokens: 200 });
    expect(both.signInOptions).toEqual(["Sign in with single sign-on"]);
    expect(both.ssoSignIn).toBe(200);
    expect(both.scimSync).toBe(200);
    expect(adminPages(both.setup)).toEqual({ sso: "Single sign-on and SCIM", domains: "Domains" });
    expect(both.warnings).toEqual([]);
  });

  it("offers only single sign-on with SCIM off, and says whose people SCIM still manages", async () => {
    const only = await restarted({ sso: true, scim: false });
    expect(only.routes).toEqual({ domains: 200, connections: 200, tokens: 404 });
    expect(only.signInOptions).toEqual(["Sign in with single sign-on"]);
    expect(only.ssoSignIn).toBe(200);
    expect(only.scimSync).toBe(404);
    expect(adminPages(only.setup)).toEqual({ sso: "Single sign-on", domains: "Domains" });
    expect(only.warnings).toHaveLength(1);
    expect(only.warnings[0]).toContain(`SCIM manages people or teams in ${scim.slug}`);
    expect(only.warnings[0]).toContain("core-platform scim release");
  });

  it("offers only SCIM with single sign-on off, and says which org nobody can enter", async () => {
    const only = await restarted({ sso: false, scim: true });
    expect(only.routes).toEqual({ domains: 200, connections: 404, tokens: 200 });
    expect(only.signInOptions).toEqual([]);
    expect(only.ssoSignIn).toBe(404);
    expect(only.scimSync).toBe(200);
    expect(adminPages(only.setup)).toEqual({ sso: "SCIM provisioning", domains: "Domains" });
    expect(only.warnings).toHaveLength(1);
    expect(only.warnings[0]).toContain(`the org "${sso.slug}" requires sso sign-in for ${sso.domain}`);
    expect(only.warnings[0]).toContain(
      `core-platform signin requirements remove --org ${sso.slug} --domain ${sso.domain} --yes`,
    );
  });

  it("offers neither with both off, and warns of both", async () => {
    expect(identityProviders({ sso: false, scim: false })).toEqual([]);
    const neither = await restarted({ sso: false, scim: false });
    expect(neither.routes).toEqual({ domains: 404, connections: 404, tokens: 404 });
    expect(neither.signInOptions).toEqual([]);
    expect(neither.ssoSignIn).toBe(404);
    expect(neither.scimSync).toBe(404);
    expect(adminPages(neither.setup)).toEqual({});
    expect(neither.warnings).toHaveLength(2);
  });

  it("goes on refusing password sign-in for a required domain while single sign-on is off", async () => {
    const { setup } = await restarted({ sso: false, scim: false });
    const refused = await browser(setup.cp).post("/sign-in/email", {
      email: `owner@${sso.domain}`,
      password: "whatever it was",
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await refused.text()).toContain("SSO_REQUIRED");
  });

  it("lets someone who only ever used single sign-on set a password once it's off", async () => {
    const { setup } = await restarted({ sso: false, scim: false });
    await browser(setup.cp).post("/request-password-reset", { email: ssoOnly, redirectTo: "/reset-password" });
    const token = new URL(setup.mail.lastTo(ssoOnly)?.links[0] ?? "").pathname.split("/").at(-1);
    const newPassword = "a brand new passphrase";
    expect((await browser(setup.cp).post("/reset-password", { token, newPassword })).status).toBe(200);
    const signedIn = await browser(setup.cp).post("/sign-in/email", { email: ssoOnly, password: newPassword });
    expect(signedIn.status, await signedIn.text()).toBe(200);
  });

  it("picks up where it left off when both are on again", async () => {
    const { setup } = await restarted({ sso: true, scim: true });
    const again = { ...harness, setup: () => setup };
    await expect(ssoMember(again, sso, `back@${sso.domain}`)).resolves.toBeTruthy();
    expect((await scimClient(setup.cp, scim.token).createUser(scim.mail("bo"))).status).toBe(201);
  });
});
