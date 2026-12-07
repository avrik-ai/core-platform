/**
 * A console with `identityProviders()` on a migrated test database: a small `projects` module and a memory mailer.
 * People sign up and sign in through the console's own handlers. Orgs, memberships and role assignments are fixtures
 * written directly.
 */
import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { type IdentityProvidersOptions, identityProviders } from "../../../src/identity/index.ts";
import type { Module } from "../../../src/platform/module/define-module.ts";
import { defineModule } from "../../../src/platform/module/define-module.ts";
import { type Console, createConsole, type Mailer, type MailMessage } from "../../../src/server/index.ts";
import { defineBrand } from "../../../src/ui/brand/define-brand.ts";
import { fakeModule } from "../../unit/console/helpers.ts";
import type { TestDatabase } from "../helpers.ts";
import { randomUUID } from "node:crypto";

export const BASE_URL = "http://localhost:3100";
export const TEST_SECRET = "identity-providers-test-secret-0123456789";
export const PASSWORD = "correct horse battery staple";
const DAY = 86_400_000;
/** What the licensing tests license single sign-on and SCIM as. */
export const FEATURE = "enterprise-identity";

const load = async () => ({ default: () => null });

export type TestConsole = { cp: Console; mail: ReturnType<typeof memoryMailer>; database: TestDatabase };

export type SentMail = MailMessage & { links: string[] };

export function memoryMailer(): Mailer & { sent: SentMail[]; lastTo(to: string): SentMail | undefined } {
  const sent: SentMail[] = [];
  return {
    sent,
    async send(message) {
      const links = [...`${message.text ?? ""} ${message.html ?? ""}`.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((match) =>
        match[0].replace(/&amp;/g, "&"),
      );
      sent.push({ ...message, links });
    },
    lastTo(to) {
      return sent.filter((message) => message.to.toLowerCase() === to.toLowerCase()).at(-1);
    },
  };
}

let clients = 0;

/**
 * A cookie jar calling `cp`'s handlers. `baseURL` is the console's own; paths under /api/ go to it as they are, and
 * other paths go to /api/auth. Each client has its own source address, so per-source sign-in limits don't add up.
 */
export function consoleClient(cp: Console, options: { baseURL: string; origin?: string }) {
  const origin = options.origin ?? options.baseURL;
  const ip = `10.9.${process.pid % 250}.${++clients % 250}`;
  const cookies = new Map<string, string>();
  async function request(path: string, init: RequestInit & { json?: unknown } = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("origin")) headers.set("origin", origin);
    if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", ip);
    if (cookies.size > 0) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    const url = path.startsWith("http")
      ? path
      : `${options.baseURL}${path.startsWith("/api/") ? "" : "/api/auth"}${path}`;
    const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")) as keyof Console["api"];
    const response = await cp.api[method](new Request(url, { ...init, method, headers, body, redirect: "manual" }));
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const [name, ...rest] = (pair ?? "").split("=");
      if (!name) continue;
      const value = rest.join("=");
      if (value === "" || /max-age=0/i.test(cookie)) cookies.delete(name.trim());
      else cookies.set(name.trim(), value);
    }
    return response;
  }
  return {
    cookies,
    request,
    get: (path: string) => request(path, { method: "GET" }),
    post: (path: string, json: unknown = {}) => request(path, { method: "POST", json }),
    put: (path: string, json: unknown = {}) => request(path, { method: "PUT", json }),
    delete: (path: string) => request(path, { method: "DELETE" }),
    headers: () => new Headers({ cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") }),
  };
}

export type ConsoleClient = ReturnType<typeof consoleClient>;

/** Builds a console with `identityProviders(options)`. */
export async function createTestConsole(
  database: TestDatabase,
  options: IdentityProvidersOptions = {},
  consoleOptions: { modules?: Module[] } = {},
): Promise<TestConsole> {
  const mail = memoryMailer();
  const cp = createConsole({
    brand: defineBrand({ name: "Test Console" }),
    landing: load,
    modules: consoleOptions.modules ?? [defineModule(fakeModule("projects"))],
    database: database.db as unknown as CorePlatformDatabase,
    auth: { baseURL: BASE_URL, secret: TEST_SECRET, mailer: mail, selfSignUp: true },
    extensions: identityProviders(options),
    directory: { orgs: { mode: "multi" } },
  });
  await cp.authz.syncBuiltIns();
  return { cp, mail, database };
}

/** A cookie jar calling the console's handlers, as a browser would, at the test console's address. */
export function browser(cp: Console, options: { origin?: string } = {}) {
  return consoleClient(cp, { baseURL: BASE_URL, ...options });
}

export type Browser = ReturnType<typeof browser>;

const unique = (prefix: string) => `${prefix}-${process.pid}-${randomUUID().slice(0, 8)}`;

/** Test fixtures written directly to core_platform, as core-platform's tests do. */
export function fixtures(setup: TestConsole) {
  const { database } = setup;
  return {
    async org(name = "Test Org", slug = unique("org").toLowerCase()) {
      const id = randomUUID();
      await database.query("insert into core_platform.orgs (id, name, slug) values ($1, $2, $3)", [id, name, slug]);
      return { id, slug };
    },
    async user(email = `${unique("person")}@example.com`) {
      const id = randomUUID();
      await database.query(
        "insert into core_platform.users (id, email, name, email_verified) values ($1, $2, $3, true)",
        [id, email.toLowerCase(), "Test Person"],
      );
      return { id, email: email.toLowerCase() };
    },
    async member(orgId: string, userId: string, status = "active") {
      await database.query(
        "insert into core_platform.org_members (id, org_id, user_id, status) values (gen_random_uuid(), $1, $2, $3)",
        [orgId, userId, status],
      );
    },
    /** A built-in role's id, such as "platform:security-admin". */
    async builtInRole(key: string) {
      const [row] = await database.query<{ id: string }>(
        "select id from core_platform.roles where builtin_key = $1 and org_id is null",
        [key],
      );
      if (!row) throw new Error(`No built-in role ${key}`);
      return row.id;
    },
    async assign(orgId: string, userId: string, roleKey: string) {
      await this.assignRole(orgId, userId, await this.builtInRole(roleKey));
    },
    /** Assigns a role by its id, such as a custom role's. */
    async assignRole(orgId: string, userId: string, roleId: string) {
      await database.query(
        `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id)
         values (gen_random_uuid(), $1, $2, 'user', $3)`,
        [orgId, roleId, userId],
      );
    },
    /** An App in the org with these modules on. */
    async app(orgId: string, modules: string[], name = "Test App") {
      const id = randomUUID();
      await database.query(
        "insert into core_platform.apps (id, org_id, name, slug, enabled_modules) values ($1, $2, $3, $4, $5)",
        [id, orgId, name, unique("app").toLowerCase(), JSON.stringify(modules)],
      );
      return id;
    },
    /** A person signed up with a password, a member of `orgId` with `role`, signed in to that org. */
    async person(orgId: string, role: string | null, email = `${unique("person")}@example.com`) {
      const person = browser(setup.cp);
      await person.post("/sign-up/email", { email, password: PASSWORD, name: "Test Person" });
      const link = setup.mail.lastTo(email)?.links[0];
      if (link) await person.get(link);
      const [user] = await database.query<{ id: string }>("select id from core_platform.users where email = $1", [
        email.toLowerCase(),
      ]);
      if (!user) throw new Error(`Sign-up failed for ${email}`);
      await this.member(orgId, user.id);
      if (role) await this.assign(orgId, user.id, role);
      await person.post("/core-platform/switch-org", { orgId });
      return { person, userId: user.id, email: email.toLowerCase() };
    },
    /**
     * Ends the org's grant of the licensed feature yesterday, with no grace, so it's read-only for `readOnlyDays`. The grant API takes only future end dates, so the fixture moves it.
     */
    async expireLicense(orgId: string, readOnlyDays = 30) {
      await database.query(
        `update core_platform.entitlements set expires_at = now() - interval '1 day', grace_days = 0, read_only_days = $2
         where org_id = $1 and module_id = '${FEATURE}'`,
        [orgId, readOnlyDays],
      );
    },
    /** Grants the licensed feature to the org, for a console that licenses it (`licensing: { feature: FEATURE }`). */
    async license(orgId: string, endsInDays = 365, options: { graceDays?: number; readOnlyDays?: number } = {}) {
      await setup.cp.licensing.grant({
        orgId,
        moduleId: FEATURE,
        endsAt: new Date(Date.now() + endsInDays * DAY),
        graceDays: options.graceDays ?? 0,
        readOnlyDays: options.readOnlyDays ?? 30,
      });
    },
  };
}
