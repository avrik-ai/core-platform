/**
 * Starts the Postgres server that every database test uses, and shares its admin URL. Set DATABASE_URL to use an
 * existing server instead; its user must be able to create databases.
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { TestProject } from "vitest/node";

import { migrateCorePlatform } from "../../src/db/migrate.ts";
import { parseKeyring } from "../../src/server/trust/keys.ts";
import { createTrustRuntime } from "../../src/server/trust/runtime.ts";
import { upgradeTrust } from "../../src/server/trust/upgrade.ts";
import { TEST_MASTER_KEY } from "../fixtures/trust/test-key.ts";

declare module "vitest" {
  export interface ProvidedContext {
    adminUrl: string;
    postgresImage: string;
    /** A database migrated to the current version, copied for each test file that needs one. */
    templateDatabase: string;
  }
}

export default async function setup(project: TestProject) {
  let container: StartedPostgreSqlContainer | undefined;
  let adminUrl = process.env.DATABASE_URL;
  const image = process.env.POSTGRES_IMAGE ?? "postgres:18-alpine";

  if (!adminUrl) {
    container = await new PostgreSqlContainer(image).start();
    adminUrl = container.getConnectionUri();
  }

  const template = `core_platform_template_${process.pid}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${template}`);
  await admin.query(`CREATE DATABASE ${template}`);
  const templateUrl = new URL(adminUrl);
  templateUrl.pathname = `/${template}`;
  const pool = new pg.Pool({ connectionString: templateUrl.toString(), max: 2 });
  try {
    await migrateCorePlatform(drizzle(pool));
    // Sealed with the test key, as `core-platform trust upgrade` does, so every copy starts protected.
    const runtime = createTrustRuntime({
      keys: { id: "test", load: async () => parseKeyring(TEST_MASTER_KEY, "the test key") },
    });
    await upgradeTrust(drizzle(pool) as never, runtime);
  } finally {
    await pool.end();
  }

  project.provide("adminUrl", adminUrl);
  project.provide("templateDatabase", template);
  project.provide("postgresImage", process.env.DATABASE_URL ? "DATABASE_URL" : image);

  return async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${template} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    await container?.stop();
  };
}
