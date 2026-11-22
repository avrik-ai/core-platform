/**
 * `pnpm db:seed`: the product's development data, after `core-platform seed` made the demo org (`demo`), its App
 * (`demo-app`) and admin@example.com, the Org Owner. Compose runs it as the product-seed task; it never runs at
 * startup, and it refuses unless CORE_PLATFORM_ALLOW_SEED=true and NODE_ENV isn't production, like the platform's seed.
 *
 * It records the product's modules and their built-in roles, turns the notes module on in the demo App, makes the
 * admin its Owner, sets the admin's development password, and adds sample notes. Running it again changes nothing.
 * It uses only the package's public exports and the `core-platform` operator CLI.
 */
import { apps, newId, orgs, users } from "@avrik-ai/core-platform/db";
import { consoleMailer, createCorePlatformAuth, createCorePlatformAuthz } from "@avrik-ai/core-platform/server";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { notesAuthorization } from "./modules/notes/authorization";
import { notebooks, noteRows } from "./modules/notes/db/schema";
import { setting } from "./settings";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const DEV_EMAIL = "admin@example.com";
/** The development password, set only here. */
export const DEV_PASSWORD = "core-platform-dev";
const ORG = "demo";
const APP = "demo-app";

/** The parts of Better Auth's context the seed uses (`auth.betterAuth`, which follows Better Auth's semver). */
type BetterAuthContext = {
  password: { hash(password: string): Promise<string> };
  internalAdapter: {
    findCredentialAccount(userId: string): Promise<{ id: string; password?: string | null } | null>;
    linkAccount(account: { userId: string; providerId: string; accountId: string; password: string }): Promise<unknown>;
    updateUser(userId: string, data: { emailVerified: boolean }): Promise<unknown>;
  };
};

function cli(...args: string[]): string {
  return execFileSync(join(process.cwd(), "node_modules/.bin/core-platform"), args, { encoding: "utf8" });
}

async function seed() {
  if (process.env.CORE_PLATFORM_ALLOW_SEED !== "true") {
    throw new Error("Set CORE_PLATFORM_ALLOW_SEED=true to seed development data.");
  }
  if (process.env.NODE_ENV === "production") throw new Error("The product seed never runs in production.");

  const pool = new pg.Pool({ connectionString: setting("DATABASE_URL") });
  try {
    const db = drizzle(pool);
    const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, ORG)).limit(1);
    const [app] = org
      ? await db
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.orgId, org.id), eq(apps.slug, APP)))
          .limit(1)
      : [];
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, DEV_EMAIL)).limit(1);
    if (!org || !app || !admin) throw new Error("Run `core-platform seed` first: the demo org isn't there.");

    // The modules' actions and built-in roles, which the console also records when it starts.
    const auth = createCorePlatformAuth({
      db: db as never,
      baseURL: setting("CORE_PLATFORM_BASE_URL"),
      secret: setting("CORE_PLATFORM_AUTH_SECRET"),
      mailer: consoleMailer(),
    });
    await createCorePlatformAuthz(auth, { modules: [notesAuthorization] }).syncBuiltIns();

    cli("apps", "enable-module", "--module", "notes", "--org", ORG, "--app", APP);
    const roles = cli("authz", "role", "list", "--org", ORG, "--user", DEV_EMAIL);
    if (!/^Notes Owner\t/m.test(roles))
      cli("authz", "role", "assign", "--org", ORG, "--user", DEV_EMAIL, "--role", "Notes Owner");

    const context = await (auth.betterAuth as { $context: Promise<BetterAuthContext> }).$context;
    if (!(await context.internalAdapter.findCredentialAccount(admin.id))) {
      await context.internalAdapter.linkAccount({
        userId: admin.id,
        providerId: "credential",
        accountId: admin.id,
        password: await context.password.hash(DEV_PASSWORD),
      });
    }
    await context.internalAdapter.updateUser(admin.id, { emailVerified: true });

    const [existing] = await db
      .select({ id: notebooks.id })
      .from(notebooks)
      .where(eq(notebooks.appId, app.id))
      .limit(1);
    if (!existing) {
      const notebookId = newId();
      await db.insert(notebooks).values({ id: notebookId, orgId: org.id, appId: app.id, name: "General" });
      await db.insert(noteRows).values(
        ["Welcome", "Your first product module", "Next steps"].map((title, index) => ({
          id: newId(),
          orgId: org.id,
          appId: app.id,
          notebookId,
          title,
          body: "A sample note from the product seed.",
          createdBy: admin.id,
          createdAt: new Date(Date.now() - index * 86_400_000),
        })),
      );
    }
    // Single-org addresses carry no org (docs/directory.md).
    const home = `${process.env.CORE_PLATFORM_ORG_MODE === "multi" ? `/${ORG}` : ""}/${APP}/notes/notes`;
    console.log(`Seeded the product. Sign in as ${DEV_EMAIL} with the password ${DEV_PASSWORD}, then open ${home}.`);
  } finally {
    await pool.end();
  }
}

try {
  await seed();
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
