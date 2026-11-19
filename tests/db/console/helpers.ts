/**
 * Helpers for feature 007's integration tests (task T004): a console on a migrated test database, signed-in people
 * with roles, and the request resolution they get.
 */

import { z } from "zod";

import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { defineModule, type Module } from "../../../src/platform/module/define-module.ts";
import { simulatedAwsProvider } from "../../../src/server/cloud/providers/simulated.ts";
import { type Console, type ConsoleOptions, createConsole } from "../../../src/server/console/create-console.ts";
import { consoleInternalsOf } from "../../../src/server/console/internals.ts";
import { resolveFor } from "../../../src/server/console/resolve.ts";
import { defineBrand } from "../../../src/ui/brand/define-brand.ts";
import { appFor, fakeModule, load } from "../../unit/console/helpers.ts";
import { BASE_URL, browser, memoryMailer, TEST_SECRET } from "../auth/helpers.ts";
import { builtInRole, worlds } from "../authz/helpers.ts";
import type { TestDatabase } from "../helpers.ts";

export { builtInRole, worlds };

export const PASSWORD = "correct horse battery staple";

/** The people the console tests use (research R16's fixture kinds). */
export const PRINCIPAL_KINDS = [
  "owner",
  "notesViewerInSales",
  "securityAdmin",
  "userAdmin",
  "noRoles",
  "otherOrg",
] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

/** The default test modules: `notes` (free, with a dashboard, settings and an Admin item) and `reports` (paid). */
export function testModules(): Module[] {
  const settings = { label: "Notes", schema: z.object({ days: z.number().optional() }), defaults: {} };
  return [
    defineModule(fakeModule("notes", { app: appFor("notes", { settings }) })),
    defineModule(
      fakeModule("reports", {
        app: appFor("reports", { license: { required: true } }),
        nav: [{ label: "Reports", page: "items", action: "reports:item:read" }],
      }),
    ),
  ];
}

export type TestConsole = { cp: Console; mail: ReturnType<typeof memoryMailer>; database: TestDatabase };

export function createTestConsole(
  database: TestDatabase,
  modules: Module[] = testModules(),
  /** `cloud` adds the simulated provider; `licensing` is feature 009's console option. */
  options: {
    cloud?: boolean;
    licensing?: ConsoleOptions["licensing"];
    extensions?: ConsoleOptions["extensions"];
    /** Feature 013: the suite runs multi-org (vitest.db.config.ts); single-org tests pass "single". */
    orgMode?: "single" | "multi";
    /** Feature 005's `directory.orgs.allowCreation`. */
    allowOrgCreation?: boolean;
    /** Feature 003's `auth.selfSignUp`; on unless set to false. */
    selfSignUp?: boolean;
  } = {},
): TestConsole {
  const mail = memoryMailer();
  const cp = createConsole({
    ...(options.licensing ? { licensing: options.licensing } : {}),
    ...(options.extensions ? { extensions: options.extensions } : {}),
    brand: defineBrand({ name: "Test Console" }),
    landing: load,
    modules,
    database: database.db as unknown as CorePlatformDatabase,
    auth: { baseURL: BASE_URL, secret: TEST_SECRET, mailer: mail, selfSignUp: options.selfSignUp ?? true },
    ...(options.cloud ? { cloud: { providers: [simulatedAwsProvider()] } } : {}),
    ...(options.orgMode || options.allowOrgCreation
      ? {
          directory: {
            orgs: {
              ...(options.orgMode ? { mode: options.orgMode } : {}),
              ...(options.allowOrgCreation ? { allowCreation: true } : {}),
            },
          },
        }
      : {}),
  });
  return { cp, mail, database };
}

let people = 0;

/** A verified person who is an active member of each org, signed in, with the first org current. */
export async function signedIn(setup: TestConsole, orgIds: unknown[]) {
  const email = `person-${process.pid}-${++people}@example.com`;
  const person = browser(setup.cp.auth);
  await person.post("/sign-up/email", { email, password: PASSWORD });
  const [user] = await setup.database.query<{ id: string }>("select id from core_platform.users where email = $1", [
    email,
  ]);
  for (const orgId of orgIds) {
    await setup.database.query(
      "insert into core_platform.org_members (id, org_id, user_id, status) values (gen_random_uuid(), $1, $2, 'active')",
      [orgId, user?.id],
    );
  }
  await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
  if (orgIds[0]) await person.post("/core-platform/switch-org", { orgId: orgIds[0] });
  return { person, userId: String(user?.id), email };
}

/** Resolves an address as the person's browser would request it. */
export function resolveAs(
  setup: TestConsole,
  person: { headers(): Headers } | null,
  path: string,
  homeCookie?: string,
) {
  const url = new URL(path, BASE_URL);
  return resolveFor(consoleInternalsOf(setup.cp), {
    path: url.pathname.split("/").filter(Boolean),
    search: url.search,
    headers: person?.headers() ?? new Headers(),
    homeCookie,
  });
}
