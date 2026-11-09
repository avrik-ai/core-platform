/**
 * Development seed data: a demo org, App and admin user (FR-031 to FR-033, research R14). Internal; the CLI's
 * `core-platform seed` runs it. It refuses unless CORE_PLATFORM_ALLOW_SEED=true, and always refuses in production.
 */
import { type CorePlatformDatabase, corePlatformMigrationStatus } from "./migrate";
import { apps, orgMembers, orgs, users } from "./schema/index";

/** Fixed ids, so seeding again finds the same records. */
export const DEMO = {
  orgId: "019a0000-0000-7000-8000-000000000001",
  appId: "019a0000-0000-7000-8000-000000000002",
  userId: "019a0000-0000-7000-8000-000000000003",
  membershipId: "019a0000-0000-7000-8000-000000000004",
  orgSlug: "demo",
  appSlug: "demo-app",
  // example.com is reserved for documentation, so this is no one's address. There's no password: sign-in arrives
  // with feature 003.
  email: "admin@example.com",
} as const;

export type SeedRefusal = "not-allowed" | "production" | "pending";

export class SeedRefusedError extends Error {
  readonly reason: SeedRefusal;

  constructor(reason: SeedRefusal, message: string) {
    super(message);
    this.name = "SeedRefusedError";
    this.reason = reason;
  }
}

export type SeedOptions = {
  env: Record<string, string | undefined>;
  migrationsFolder?: string;
};

export async function seedDemoData(db: CorePlatformDatabase, options: SeedOptions): Promise<{ created: number }> {
  if (options.env.NODE_ENV === "production") {
    throw new SeedRefusedError("production", "Seeding never runs in production.");
  }
  if (options.env.CORE_PLATFORM_ALLOW_SEED !== "true") {
    throw new SeedRefusedError(
      "not-allowed",
      "Seeding is for development only. Set CORE_PLATFORM_ALLOW_SEED=true to run it.",
    );
  }
  const status = await corePlatformMigrationStatus(
    db,
    options.migrationsFolder ? { migrationsFolder: options.migrationsFolder } : {},
  );
  if (status.pending.length > 0 || status.newer) {
    throw new SeedRefusedError("pending", "Run core-platform migrate first.");
  }

  return db.transaction(async (tx) => {
    const inserted = await Promise.all([
      tx
        .insert(orgs)
        .values({ id: DEMO.orgId, name: "Demo", slug: DEMO.orgSlug })
        .onConflictDoNothing()
        .returning({ id: orgs.id }),
      tx
        .insert(users)
        .values({ id: DEMO.userId, email: DEMO.email, name: "Demo Admin" })
        .onConflictDoNothing()
        .returning({ id: users.id }),
    ]);
    const more = [
      await tx
        .insert(apps)
        .values({ id: DEMO.appId, orgId: DEMO.orgId, name: "Demo App", slug: DEMO.appSlug })
        .onConflictDoNothing()
        .returning({ id: apps.id }),
      await tx
        .insert(orgMembers)
        .values({ id: DEMO.membershipId, orgId: DEMO.orgId, userId: DEMO.userId, status: "active" })
        .onConflictDoNothing()
        .returning({ id: orgMembers.id }),
    ];
    return { created: [...inserted, ...more].reduce((total, rows) => total + rows.length, 0) };
  });
}
