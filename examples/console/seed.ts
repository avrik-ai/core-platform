/**
 * `pnpm example:seed`: development data for the reference console (feature 007, research R16), run after
 * `core-platform migrate`, `pnpm example:migrate` and `core-platform seed`, as a one-off task (constitution Principle
 * VII). It runs only with CORE_PLATFORM_ALLOW_SEED=true and never in production, like the platform's seed.
 *
 * It sets the documented development password for the platform seed's admin, turns the example modules on in three
 * Apps, gives the admin each module's Owner role (Org Owner covers only `platform:*` actions), creates the fixture
 * people the scenarios and end-to-end tests use, and adds sample notes. Running it again changes nothing.
 *
 * Inside this repository it uses the platform's internals directly; a product's own seed would use the operator CLI.
 */

import { hashPassword } from "better-auth/crypto";
import { and, eq, inArray } from "drizzle-orm";

import { newId } from "../../src/db/ids";
import type { CorePlatformDatabase } from "../../src/db/migrate";
import { roleAssignments } from "../../src/db/schema/access";
import { apps, entitlements } from "../../src/db/schema/apps";
import { accounts } from "../../src/db/schema/auth";
import { orgMembers, orgs, users } from "../../src/db/schema/identity";
import { DEMO } from "../../src/db/seed";
import { assignRoleAs } from "../../src/server/authz/admin";
import { builtinId } from "../../src/server/authz/builtins";
import type { CorePlatformAuthz } from "../../src/server/authz/create-authz";
import { authzInternalsOf } from "../../src/server/authz/internals";
import { resolveOrgMode } from "../../src/server/directory/org-mode";
import type { AppModule, ModuleAuthorization } from "../../src/server/index";
import { notebooks, noteRows } from "../modules/notes/db/schema";
import { DEV_EMAIL, DEV_PASSWORD, FIXTURE_PEOPLE, LARGE_PERSON } from "./fixtures";

export { DEV_EMAIL, DEV_PASSWORD, FIXTURE_PEOPLE, LARGE_PERSON };

export const SEED_APPS = [
  { slug: DEMO.appSlug, name: "Demo App" },
  { slug: "sales", name: "Sales" },
  { slug: "marketing", name: "Marketing" },
] as const;

export class ExampleSeedRefused extends Error {}

type Db = CorePlatformDatabase;

async function person(db: Db, email: string, name: string, hash: string): Promise<string> {
  const [found] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  const id = found?.id ?? newId();
  if (!found) await db.insert(users).values({ id, email, name, emailVerified: true });
  else await db.update(users).set({ emailVerified: true }).where(eq(users.id, id));
  const [credential] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, id), eq(accounts.providerId, "credential")))
    .limit(1);
  if (!credential) {
    await db
      .insert(accounts)
      .values({ id: newId(), userId: id, accountId: id, providerId: "credential", password: hash });
  }
  return id;
}

async function membership(db: Db, orgId: string, userId: string) {
  const [found] = await db
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
    .limit(1);
  if (!found) await db.insert(orgMembers).values({ id: newId(), orgId, userId, status: "active" });
}

export type ExampleSetup = {
  authz: CorePlatformAuthz;
  declarations: { authorization: ModuleAuthorization; app?: AppModule }[];
};

export async function seedExample(db: Db, setup: ExampleSetup, env: Record<string, string | undefined> = process.env) {
  if (env.CORE_PLATFORM_ALLOW_SEED !== "true") {
    throw new ExampleSeedRefused("Set CORE_PLATFORM_ALLOW_SEED=true to seed development data.");
  }
  if (env.NODE_ENV === "production") throw new ExampleSeedRefused("The example seed never runs in production.");
  const [demo] = await db.select().from(orgs).where(eq(orgs.id, DEMO.orgId)).limit(1);
  if (!demo) throw new ExampleSeedRefused("Run `core-platform seed` first: the demo org isn't there.");

  await setup.authz.syncBuiltIns();
  const internals = authzInternalsOf(setup.authz);
  const moduleIds = setup.declarations.map((module) => module.authorization.id);
  const free = setup.declarations.filter((module) => !module.app?.license).map((module) => module.authorization.id);
  const hash = await hashPassword(DEV_PASSWORD);

  const admin = await person(db, DEV_EMAIL, "Demo Admin", hash);
  const ids: Record<keyof typeof FIXTURE_PEOPLE, string> = {} as never;
  for (const [kind, { email, name }] of Object.entries(FIXTURE_PEOPLE)) {
    ids[kind as keyof typeof FIXTURE_PEOPLE] = await person(db, email, name, hash);
  }
  for (const id of [admin, ...Object.values(ids)]) await membership(db, DEMO.orgId, id);

  // Apps, each with the free example modules on and their default settings.
  const appIds: Record<string, string> = {};
  for (const app of SEED_APPS) {
    const [found] = await db
      .select({ id: apps.id })
      .from(apps)
      .where(and(eq(apps.orgId, DEMO.orgId), eq(apps.slug, app.slug)))
      .limit(1);
    const id = found?.id ?? (app.slug === DEMO.appSlug ? DEMO.appId : newId());
    if (!found) await db.insert(apps).values({ id, orgId: DEMO.orgId, name: app.name, slug: app.slug });
    const config: Record<string, unknown> = {};
    for (const module of setup.declarations) {
      const id = module.authorization.id;
      if (free.includes(id) && module.app?.settings) config[id] = module.app.settings.defaults;
    }
    const [row] = await db.select().from(apps).where(eq(apps.id, id)).limit(1);
    const enabled = new Set([...(row?.enabledModules ?? []), ...free]);
    await db
      .update(apps)
      .set({ enabledModules: [...enabled].sort(), moduleConfig: { ...config, ...(row?.moduleConfig ?? {}) } })
      .where(eq(apps.id, id));
    appIds[app.slug] = id;
  }

  // Paid example modules: on in Sales but with the entitlement removed, the "on but not entitled" case the gate
  // fixes (research R16). A module can't be turned on without an entitlement (005 FR-018), so it's granted first.
  const paid = moduleIds.filter((id) => !free.includes(id));
  for (const moduleId of paid) {
    const sales = appIds.sales as string;
    const [row] = await db.select().from(apps).where(eq(apps.id, sales)).limit(1);
    if (!row?.enabledModules.includes(moduleId)) {
      await db.insert(entitlements).values({ id: newId(), orgId: DEMO.orgId, moduleId });
      await db
        .update(apps)
        .set({ enabledModules: [...new Set([...(row?.enabledModules ?? []), moduleId])].sort() })
        .where(eq(apps.id, sales));
      await db.delete(entitlements).where(and(eq(entitlements.orgId, DEMO.orgId), eq(entitlements.moduleId, moduleId)));
    }
  }

  // Feature 013: a single-org installation has only the demo org; a multi-org one also gets "other" and "acme".
  const multi = resolveOrgMode(undefined, env) === "multi";

  // A second org for the fixture member of another org.
  const [otherOrg] = await db.select().from(orgs).where(eq(orgs.slug, "other")).limit(1);
  const otherId = otherOrg?.id ?? newId();
  if (multi) {
    if (!otherOrg) await db.insert(orgs).values({ id: otherId, name: "Other Org", slug: "other" });
    await membership(db, otherId, ids.otherOrg);
  }

  const assign = async (orgId: string, userId: string, roleKey: string, appId: string | null = null) => {
    const roleId = builtinId("role", roleKey);
    const [exists] = await db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.userId, userId), eq(roleAssignments.roleId, roleId)),
      )
      .limit(1);
    if (exists) return;
    await assignRoleAs(
      { kind: "operator", internals, orgId },
      { roleId, principal: { type: "user", id: userId }, appId },
      { auditAs: { actor: { type: "system", label: "example seed" }, source: "cli" } },
    );
  };
  await assign(DEMO.orgId, admin, "platform:org-owner");
  for (const moduleId of moduleIds) await assign(DEMO.orgId, admin, `${moduleId}:owner`);
  await assign(DEMO.orgId, ids.notesViewerInSales, "notes:viewer", appIds.sales as string);
  await assign(DEMO.orgId, ids.securityAdmin, "platform:security-admin");
  await assign(DEMO.orgId, ids.userAdmin, "platform:user-admin");
  await assign(DEMO.orgId, ids.appAdminInSales, "platform:app-admin", appIds.sales as string);
  await assign(DEMO.orgId, ids.otherOrg, "notes:viewer", appIds.sales as string);
  if (multi) await assign(otherId, ids.otherOrg, "platform:org-owner");

  // Feature 009 (research R15): an org with a billing grant for Reports, so License and modules has a subscription
  // source to show. 007's "on but not entitled" case stays in demo.
  if (multi) {
    const [acmeOrg] = await db.select().from(orgs).where(eq(orgs.slug, "acme")).limit(1);
    const acmeId = acmeOrg?.id ?? newId();
    if (!acmeOrg) await db.insert(orgs).values({ id: acmeId, name: "Acme", slug: "acme" });
    await membership(db, acmeId, admin);
    await assign(acmeId, admin, "platform:org-owner");
    if (paid.includes("reports")) {
      const [granted] = await db
        .select({ id: entitlements.id })
        .from(entitlements)
        .where(and(eq(entitlements.orgId, acmeId), eq(entitlements.moduleId, "reports")))
        .limit(1);
      if (!granted) {
        await db.insert(entitlements).values({
          id: newId(),
          orgId: acmeId,
          moduleId: "reports",
          limits: { seats: 5 },
          expiresAt: new Date(Date.now() + 365 * 86_400_000),
        });
      }
    }
  }

  // Sample notebooks and notes, once per App.
  for (const [slug, appId] of Object.entries(appIds)) {
    const [existing] = await db.select({ id: notebooks.id }).from(notebooks).where(eq(notebooks.appId, appId)).limit(1);
    if (existing) continue;
    const general = newId();
    const ideas = newId();
    await db.insert(notebooks).values([
      { id: general, orgId: DEMO.orgId, appId, name: "General" },
      { id: ideas, orgId: DEMO.orgId, appId, name: "Ideas" },
    ]);
    await db.insert(noteRows).values(
      Array.from({ length: 6 }, (_, index) => ({
        id: newId(),
        orgId: DEMO.orgId,
        appId,
        notebookId: index % 2 ? ideas : general,
        title: `${slug} note ${index + 1}`,
        body: `A sample note in ${slug}.`,
        visibility: index === 5 ? "private" : "shared",
        createdBy: admin,
        createdAt: new Date(Date.now() - index * 86_400_000),
      })),
    );
  }

  await db
    .update(orgMembers)
    .set({ lastAppId: appIds.sales as string })
    .where(and(eq(orgMembers.orgId, DEMO.orgId), inArray(orgMembers.userId, [admin, ids.otherOrg])));
  // Each person's current org starts unset; signing in picks the last one used.
  return { admin, people: ids, apps: appIds, otherOrg: otherId };
}

/**
 * `--large`: an org with 1,000 Apps and an Org Owner who can open every one, for the palette timing (SC-006). Apps
 * go in directly, in batches, as an import would; running it again changes nothing.
 */
export async function seedLarge(db: Db, setup: ExampleSetup, env: Record<string, string | undefined> = process.env) {
  if (env.CORE_PLATFORM_ALLOW_SEED !== "true") {
    throw new ExampleSeedRefused("Set CORE_PLATFORM_ALLOW_SEED=true to seed development data.");
  }
  if (env.NODE_ENV === "production") throw new ExampleSeedRefused("The example seed never runs in production.");
  const internals = authzInternalsOf(setup.authz);
  const hash = await hashPassword(DEV_PASSWORD);
  const userId = await person(db, LARGE_PERSON.email, LARGE_PERSON.name, hash);
  const [found] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, LARGE_PERSON.org)).limit(1);
  const orgId = found?.id ?? newId();
  if (!found) await db.insert(orgs).values({ id: orgId, name: "Large Org", slug: LARGE_PERSON.org });
  await membership(db, orgId, userId);
  const existing = new Set(
    (await db.select({ slug: apps.slug }).from(apps).where(eq(apps.orgId, orgId))).map((row) => row.slug),
  );
  const missing = Array.from({ length: LARGE_PERSON.apps }, (_, index) => String(index + 1).padStart(4, "0"))
    .filter((number) => !existing.has(`app-${number}`))
    .map((number) => ({ id: newId(), orgId, name: `App ${number}`, slug: `app-${number}` }));
  for (let start = 0; start < missing.length; start += 200) {
    await db.insert(apps).values(missing.slice(start, start + 200));
  }
  const roleId = builtinId("role", "platform:org-owner");
  const [assigned] = await db
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.userId, userId), eq(roleAssignments.roleId, roleId)),
    )
    .limit(1);
  if (!assigned) {
    await assignRoleAs(
      { kind: "operator", internals, orgId },
      { roleId, principal: { type: "user", id: userId }, appId: null },
      { auditAs: { actor: { type: "system", label: "example seed" }, source: "cli" } },
    );
  }
  return { orgId, userId };
}

/** Auth and authz for the example modules, without the console's React parts (declarations.ts). */
export async function exampleSetup(db: Db): Promise<ExampleSetup> {
  const { consoleMailer, createCorePlatformAuth, createCorePlatformAuthz } = await import("../../src/server/index");
  const { exampleDeclarations } = await import("./declarations");
  const auth = createCorePlatformAuth({
    db,
    baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3200",
    secret: process.env.CORE_PLATFORM_AUTH_SECRET ?? "reference-console-secret-at-least-32-bytes",
    mailer: consoleMailer(),
  });
  const authz = createCorePlatformAuthz(auth, {
    modules: exampleDeclarations.map(({ authorization, app }) =>
      app?.license ? { ...authorization, license: app.license } : authorization,
    ),
  });
  return { authz, declarations: exampleDeclarations };
}

if (import.meta.main) {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    // Sealed like everything the platform writes (docs/security.md); `core-platform seed` already protected it.
    const { trustedDatabase } = await import("../../src/server/trust/database");
    const db = trustedDatabase(drizzle(pool) as never) as unknown as Db;
    const setup = await exampleSetup(db);
    await seedExample(db, setup);
    console.log(`Seeded the reference console. Sign in as ${DEV_EMAIL} with the password ${DEV_PASSWORD}.`);
    if (process.argv.includes("--large")) {
      await seedLarge(db, setup);
      console.log(`Seeded ${LARGE_PERSON.apps} Apps in "${LARGE_PERSON.org}" for ${LARGE_PERSON.email}.`);
    }
    console.log(
      `Fixture people (same password): ${Object.values(FIXTURE_PEOPLE)
        .map((p) => p.email)
        .join(", ")}`,
    );
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(error instanceof ExampleSeedRefused ? 6 : 1);
  } finally {
    await pool.end().catch(() => undefined);
  }
}
