/**
 * Extension services (contracts/extensions.md › Services): what `connect` receives when a console is built, and what
 * `extensionServices` gives one-off commands. Each service is bound to its extension: memberships and requirements
 * name only its own providers, audit records only its declared actions, and its secrets are its own.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { authorizeRequest } from "../../../src/server/authz/access.ts";
import { defineExtension } from "../../../src/server/extensions/define-extension.ts";
import { ExtensionServiceError, SecretUnreadableError } from "../../../src/server/extensions/errors.ts";
import { unlicensedView } from "../../../src/server/extensions/license-view.ts";
import { extensionServices } from "../../../src/server/extensions/services.ts";
import type { ExtensionAdminItem, ExtensionServices } from "../../../src/server/extensions/types.ts";
import { ProvisioningError, SignInRequirementError } from "../../../src/server/index.ts";
import { testCertificate } from "../../extensions/certificates.ts";
import { TEST_PROVIDER, TEST_SIGN_IN_PATH, testExtension, testServices } from "../../extensions/test-extension.ts";
import { BASE_URL, browser, TEST_SECRET } from "../auth/helpers.ts";
import { builtInRole, worlds } from "../authz/helpers.ts";
import { createTestConsole, PASSWORD, type TestConsole, testModules } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe("extension services", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  const probeServices: ExtensionServices[] = [];
  const probe = defineExtension({
    id: "probe",
    version: "1.0.0",
    certificate: testCertificate({ id: "probe" }),
    authorization: { actions: {}, auditActions: { "platform:probe:thing-done": "Thing done" } },
    connect: (services) => {
      probeServices.push(services);
    },
  });
  let setup: TestConsole;
  let services: ExtensionServices;

  beforeAll(async () => {
    setup = createTestConsole(database(), testModules(), { extensions: [testExtension, probe] });
    await setup.cp.authz.syncBuiltIns();
    services = testServices.current as ExtensionServices;
  });

  /** A Security Admin of a new org whose email is in `domain`, signed in with a password or through test SSO. */
  async function admin(domain: string, via: "password" | "test-sso") {
    const org = await make.org();
    const email = `ana-${unique()}@${domain}`;
    const person = browser(setup.cp.auth);
    if (via === "password") {
      await person.post("/sign-up/email", { email, password: PASSWORD });
      await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    } else {
      await person.post(TEST_SIGN_IN_PATH, { email });
    }
    const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    await make.orgMember(org.id, user?.id, { status: "active" });
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: user?.id });
    await person.post("/core-platform/switch-org", { orgId: org.id });
    const result = await authorizeRequest(
      setup.cp.authz,
      new Request(`${BASE_URL}/api/core-platform/v1/anything`, { headers: person.headers() }),
      "platform:testext:read",
      { type: "platform::Org" },
    );
    if (result instanceof Response) throw new Error(`not authorized: ${result.status}`);
    return { org, userId: String(user?.id), email, access: result.access };
  }

  it("calls connect once, with every handle", () => {
    expect(probeServices).toHaveLength(1);
    expect(Object.keys(services).sort()).toEqual(
      ["audit", "auth", "authz", "db", "memberships", "provisioning", "requirements", "secrets", "trust"].sort(),
    );
    expect(services.authz).toBe(setup.cp.authz);
  });

  it("answers requests under /api/auth with the console's Better Auth, and refuses any other address", async () => {
    const auth = services.auth as NonNullable<ExtensionServices["auth"]>;
    const ok = await auth.handler(new Request(`${BASE_URL}/api/auth/ok`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(() => auth.handler(new Request(`${BASE_URL}/api/core-platform/v1/me`))).toThrow(ExtensionServiceError);
    expect(() => auth.handler(new Request(`${BASE_URL}/api/authority`))).toThrow("only requests under /api/auth");
  });

  describe("memberships.join", () => {
    it("adds an active membership with no roles that isn't managed, audited", async () => {
      const org = await make.org();
      const user = await make.user();
      expect(await services.memberships.join(String(org.id), String(user.id), { provider: TEST_PROVIDER })).toEqual({
        joined: true,
      });
      const [member] = await database().query(
        "select status, managed_by, last_sso_at is not null as sso from core_platform.org_members where org_id = $1 and user_id = $2",
        [org.id, user.id],
      );
      expect(member).toEqual({ status: "active", managed_by: null, sso: true });
      const roles = await database().query("select 1 from core_platform.role_assignments where user_id = $1", [
        user.id,
      ]);
      expect(roles).toEqual([]);
      const records = await database().query(
        "select action, actor_type, actor_label, resource_id from core_platform.audit_log where org_id = $1",
        [org.id],
      );
      expect(records).toEqual([
        {
          action: "platform:signin:member-joined",
          actor_type: "system",
          actor_label: TEST_PROVIDER,
          resource_id: String(user.id),
        },
      ]);
    });

    it("only records the sign-in for an existing member", async () => {
      const org = await make.org();
      const user = await make.user();
      await make.orgMember(org.id, user.id, { status: "suspended" });
      expect(await services.memberships.join(String(org.id), String(user.id), { provider: TEST_PROVIDER })).toEqual({
        joined: false,
      });
      const [member] = await database().query(
        "select status from core_platform.org_members where org_id = $1 and user_id = $2",
        [org.id, user.id],
      );
      expect(member).toEqual({ status: "suspended" });
      expect(await database().query("select 1 from core_platform.audit_log where org_id = $1", [org.id])).toEqual([]);
    });

    it("doesn't bring back someone whose membership ended, until they're added again", async () => {
      const org = await make.org();
      const join = (userId: unknown) =>
        services.memberships.join(String(org.id), String(userId), { provider: TEST_PROVIDER });
      const members = async (userId: unknown) =>
        (
          await database().query("select 1 from core_platform.org_members where org_id = $1 and user_id = $2", [
            org.id,
            userId,
          ])
        ).length;

      // Their directory ended the membership: the identity provider may still sign them in, but they don't rejoin.
      const deprovisioned = await make.user();
      await services.provisioning.addMember(String(org.id), String(deprovisioned.id), "testext:conn-1");
      await services.provisioning.endMember(String(org.id), String(deprovisioned.id), "testext:conn-1");
      expect(await join(deprovisioned.id)).toEqual({ joined: false, former: true });
      expect(await members(deprovisioned.id)).toBe(0);
      // The directory adds them again, and signing in then only records the sign-in.
      await services.provisioning.addMember(String(org.id), String(deprovisioned.id), "testext:conn-1");
      expect(await join(deprovisioned.id)).toEqual({ joined: false });
      expect(await members(deprovisioned.id)).toBe(1);

      // An admin removed them in the console.
      const removed = await make.user();
      expect(await join(removed.id)).toEqual({ joined: true });
      await database().query("delete from core_platform.org_members where org_id = $1 and user_id = $2", [
        org.id,
        removed.id,
      ]);
      await database().query(
        `insert into core_platform.audit_log (id, kind, org_id, actor_type, action, resource_type, resource_id, source)
         values (gen_random_uuid(), 'admin_change', $1, 'system', 'platform:member:removed', 'OrgMember', $2, 'test')`,
        [org.id, removed.id],
      );
      expect(await join(removed.id)).toEqual({ joined: false, former: true });
      expect(await members(removed.id)).toBe(0);
      // Someone who was never a member of this org still joins.
      const fresh = await make.user();
      expect(await join(fresh.id)).toEqual({ joined: true });
    });

    it("refuses an email in a domain another org requires, and a provider that isn't the extension's", async () => {
      const domain = `held-${unique()}.test`;
      const holder = await make.org();
      await database().query(
        "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, $3)",
        [holder.id, domain, TEST_PROVIDER],
      );
      const org = await make.org();
      const user = await make.user({ email: `ben@${domain}` });
      await expect(
        services.memberships.join(String(org.id), String(user.id), { provider: TEST_PROVIDER }),
      ).rejects.toBeInstanceOf(ProvisioningError);
      await expect(
        services.memberships.join(String(holder.id), String(user.id), { provider: "someone-else" }),
      ).rejects.toBeInstanceOf(ExtensionServiceError);
    });
  });

  describe("requirements", () => {
    it("applies the lockout rule to the admin's own session", async () => {
      const domain = `lock-${unique()}.test`;
      const { access } = await admin(domain, "password");
      const refused = services.requirements.set(access, { domain, provider: TEST_PROVIDER });
      await expect(refused).rejects.toBeInstanceOf(SignInRequirementError);
      await expect(refused).rejects.toMatchObject({ code: "lockout" });
    });

    it("sets, lists and lifts a requirement through the extension's provider, audited", async () => {
      const domain = `req-${unique()}.test`;
      const { org, access, userId } = await admin(domain, "test-sso");
      await services.requirements.set(access, { domain, provider: TEST_PROVIDER });
      expect(await services.requirements.list(String(org.id))).toMatchObject([
        { orgId: String(org.id), domain, provider: TEST_PROVIDER, setBy: userId },
      ]);
      expect(await services.requirements.lift(access, { domain: `other-${domain}` })).toBe(false);
      expect(await services.requirements.lift(access, { domain })).toBe(true);
      expect(await services.requirements.list(String(org.id))).toEqual([]);
      const records = await database().query<{ action: string }>(
        "select action from core_platform.audit_log where org_id = $1 and action like 'platform:signin:%' order by at",
        [org.id],
      );
      expect(records.map((record) => record.action)).toEqual([
        "platform:signin:requirement-set",
        "platform:signin:requirement-lifted",
      ]);
    });

    it("refuses a provider the extension doesn't own", async () => {
      const domain = `own-${unique()}.test`;
      const { access } = await admin(domain, "test-sso");
      const probeSet = (probeServices[0] as ExtensionServices).requirements.set(access, {
        domain,
        provider: TEST_PROVIDER,
      });
      await expect(probeSet).rejects.toMatchObject({ code: "invalid" });
    });

    it("lets a system actor set one for a named org, with no session to check", async () => {
      const org = await make.org();
      const domain = `system-${unique()}.test`;
      await services.requirements.set({ system: "seed" }, { domain, provider: TEST_PROVIDER, orgId: String(org.id) });
      expect(await services.requirements.list(String(org.id))).toMatchObject([{ domain, setBy: null }]);
      await expect(services.requirements.set({ system: "seed" }, { domain, provider: TEST_PROVIDER })).rejects.toThrow(
        "a system actor needs an orgId",
      );
    });
  });

  describe("audit.record", () => {
    it("records declared actions for a person or the extension, and refuses others", async () => {
      const { org, access, userId } = await admin(`audit-${unique()}.test`, "password");
      const audit = (probeServices[0] as ExtensionServices).audit;
      const resource = { type: "Thing", id: "thing-1" };
      await audit.record(access, { action: "platform:probe:thing-done", orgId: String(org.id), resource });
      await audit.record(
        { system: "probe-job" },
        {
          action: "platform:probe:thing-done",
          orgId: String(org.id),
          resource,
          details: { count: 2 },
        },
      );
      await expect(
        audit.record(access, { action: "platform:probe:undeclared", orgId: String(org.id), resource }),
      ).rejects.toBeInstanceOf(ExtensionServiceError);
      const records = await database().query(
        `select kind, actor_type, actor_id, actor_label, source, resource_type, details from core_platform.audit_log
         where org_id = $1 and action = 'platform:probe:thing-done' order by at`,
        [org.id],
      );
      expect(records).toEqual([
        {
          kind: "admin_change",
          actor_type: "user",
          actor_id: userId,
          actor_label: expect.stringContaining("@"),
          source: "probe",
          resource_type: "Thing",
          details: {},
        },
        {
          kind: "admin_change",
          actor_type: "system",
          actor_id: null,
          actor_label: "probe-job",
          source: "probe",
          resource_type: "Thing",
          details: { count: 2 },
        },
      ]);
    });
  });

  describe("secrets", () => {
    it("round-trips, and gives a different ciphertext each time", async () => {
      const first = await services.secrets.encrypt("connection", "s3cret");
      const second = await services.secrets.encrypt("connection", "s3cret");
      expect(first).not.toBe(second);
      expect(first).toMatch(/^v1\./);
      expect(first).not.toContain("s3cret");
      expect(await services.secrets.decrypt("connection", first)).toBe("s3cret");
    });

    it("can't be read for another purpose, extension or auth secret, or once changed", async () => {
      const text = await services.secrets.encrypt("connection", "s3cret");
      await expect(services.secrets.decrypt("other", text)).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect((probeServices[0] as ExtensionServices).secrets.decrypt("connection", text)).rejects.toBeInstanceOf(
        SecretUnreadableError,
      );
      const elsewhere = extensionServices({
        database: database().db,
        secret: `${TEST_SECRET}-rotated`,
        extensions: [testExtension],
      }).get("testext") as ExtensionServices;
      await expect(elsewhere.secrets.decrypt("connection", text)).rejects.toBeInstanceOf(SecretUnreadableError);
      const changed = `${text.slice(0, -2)}${text.endsWith("A") ? "B" : "A"}A`;
      await expect(services.secrets.decrypt("connection", changed)).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect(services.secrets.decrypt("connection", "plaintext")).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect(services.secrets.encrypt("Not A Purpose", "x")).rejects.toBeInstanceOf(ExtensionServiceError);
    });
  });

  describe("extensionServices", () => {
    it("gives one-off commands the services with no console, calling connect", async () => {
      const connected: ExtensionServices[] = [];
      const command = defineExtension({
        id: "command",
        version: "1.0.0",
        certificate: testCertificate({ id: "command" }),
        authorization: { actions: {}, auditActions: { "platform:command:ran": "Command ran" } },
        connect: (handles) => {
          connected.push(handles);
        },
      });
      const map = extensionServices({ database: database().db, secret: TEST_SECRET, extensions: [command] });
      const handles = map.get("command") as ExtensionServices;
      expect(connected).toEqual([handles]);
      expect(handles.authz).toBeNull();
      expect(handles.auth).toBeNull();
      const org = await make.org();
      await handles.audit.record(
        { system: "migrate" },
        {
          action: "platform:command:ran",
          orgId: String(org.id),
          resource: { type: "Command", id: "migrate" },
        },
      );
      expect(await handles.secrets.decrypt("x", await handles.secrets.encrypt("x", "value"))).toBe("value");
      expect(() => extensionServices({ database: database().db, secret: "short", extensions: [command] })).toThrow(
        "at least 32 characters",
      );
    });
  });
});

describe("an Admin item's view without a license", () => {
  const item = (unlicensed: ExtensionAdminItem["unlicensed"]): ExtensionAdminItem => ({
    group: "security",
    path: "thing",
    label: "Thing",
    action: "platform:thing:read",
    unlicensed,
    load: async () => ({ default: () => null }),
  });

  it("uses a fixed choice, or asks per org, opening read-only when asking fails", async () => {
    expect(await unlicensedView(item("upgrade"), "org-1")).toBe("upgrade");
    expect(await unlicensedView(item("read-only"), "org-1")).toBe("read-only");
    const perOrg = item(async ({ orgId }) => (orgId === "empty" ? "upgrade" : "read-only"));
    expect(await unlicensedView(perOrg, "empty")).toBe("upgrade");
    expect(await unlicensedView(perOrg, "in-use")).toBe("read-only");
    expect(
      await unlicensedView(
        item(async () => {
          throw new Error("down");
        }),
        "org-1",
      ),
    ).toBe("read-only");
  });

  it("is accepted by defineExtension as a function", () => {
    expect(() =>
      defineExtension({
        id: "chooser",
        version: "1.0.0",
        certificate: testCertificate({ id: "chooser" }),
        authorization: {
          actions: {
            "platform:chooser:read": {
              label: "Read",
              description: "Read.",
              resourceType: "Org",
              level: "read",
              use: "read",
            },
          },
        },
        admin: [{ ...item(async () => "upgrade"), action: "platform:chooser:read" }],
      }),
    ).not.toThrow();
  });
});
