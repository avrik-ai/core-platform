/**
 * `pnpm example:license`: development license keys for the reference console (feature 009, research R15), so the
 * License and modules screen and the paid module's stages can be tried by hand. The key pair lives in the developer's
 * home directory, outside this repository: license signing keys never enter it (CLAUDE.md). Refuses production.
 *
 *   eval "$(pnpm --silent example:license env)"     exports CORE_PLATFORM_LICENSE_TEST_KEYS for `pnpm console`
 *   pnpm example:license sign --org demo --module reports [--seats N] [--apps N] [--starts ISO] [--ends ISO]
 *                              [--grace-days N] [--read-only-days N] [--installation]
 *   pnpm example:license notices                     runs cp.licensing.sendNotices() once
 */

import { CompactSign, exportJWK, generateKeyPair, importJWK, type JWK } from "jose";
import pg from "pg";

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const FILE = join(homedir(), ".config", "core-platform", "license-dev.json");
const DAY = 86_400;

type DevKey = { kid: string; privateJwk: JWK };

async function devKey(): Promise<DevKey> {
  if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, "utf8")) as DevKey;
  const { privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const key: DevKey = { kid: `test-dev-${randomUUID().slice(0, 8)}`, privateJwk: await exportJWK(privateKey) };
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, `${JSON.stringify(key, null, 2)}\n`, { mode: 0o600 });
  chmodSync(FILE, 0o600);
  return key;
}

function publicJwks(key: DevKey) {
  return { keys: [{ kty: "OKP", crv: "Ed25519", x: key.privateJwk.x, kid: key.kid, use: "sig", alg: "EdDSA" }] };
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

function integer(args: string[], name: string): number | undefined {
  const value = option(args, name);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${name} must be a whole number`);
  return Number(value);
}

async function scopeFor(args: string[]): Promise<{ org: string } | { installation: string }> {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform",
  });
  await client.connect();
  try {
    if (args.includes("--installation")) {
      const { rows } = await client.query<{ id: string }>("select id from core_platform.installation limit 1");
      if (!rows[0]) throw new Error("No installation row: run the platform migrations first.");
      return { installation: rows[0].id };
    }
    const slug = option(args, "org") ?? "demo";
    const { rows } = await client.query<{ id: string }>(
      "select id from core_platform.orgs where slug = $1 and removed_at is null",
      [slug],
    );
    // Any other value is signed for a made-up org, to try the wrong-scope refusal.
    return { org: rows[0]?.id ?? randomUUID() };
  } finally {
    await client.end();
  }
}

async function sign(args: string[]) {
  const key = await devKey();
  const now = Math.floor(Date.now() / 1000);
  const moduleId = option(args, "module") ?? "reports";
  const seats = integer(args, "seats");
  const apps = integer(args, "apps");
  const starts = option(args, "starts");
  const ends = option(args, "ends");
  const claims = {
    iss: "avrik",
    jti: `lic_dev_${randomUUID().slice(0, 8)}`,
    sub: "cus_dev",
    customer: "Development license",
    scope: await scopeFor(args),
    edition: "enterprise",
    modules: { [moduleId]: { ...(seats ? { seats } : {}), ...(apps ? { apps } : {}) } },
    iat: now,
    nbf: starts ? Math.floor(Date.parse(starts) / 1000) : now - DAY,
    exp: ends ? Math.floor(Date.parse(ends) / 1000) : now + 365 * DAY,
    ...(integer(args, "grace-days") !== undefined ? { grace_days: integer(args, "grace-days") } : {}),
    ...(integer(args, "read-only-days") !== undefined ? { read_only_days: integer(args, "read-only-days") } : {}),
  };
  if (claims.exp <= claims.nbf) claims.nbf = claims.exp - 400 * DAY;
  const signer = await importJWK({ ...key.privateJwk, alg: "EdDSA" }, "EdDSA");
  const token = await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
    .setProtectedHeader({ alg: "EdDSA", typ: "avrik-license+jwt", kid: key.kid })
    .sign(signer);
  console.log(token);
}

/**
 * The reference console's auth, authorization, directory and licensing, set up as console.ts does but from the
 * modules' plain declarations, so this script runs outside Next.js. The email branding repeats brand.ts's email fields.
 */
async function licensing() {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { consoleMailer, createCorePlatformAuth, createCorePlatformAuthz, createCorePlatformDirectory } = await import(
    "../../src/server/index"
  );
  const { createCorePlatformLicensing } = await import("../../src/server/license/create-licensing");
  const { exampleDeclarations } = await import("./declarations");
  const db = drizzle(
    new pg.Pool({
      connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform",
    }),
  );
  const auth = createCorePlatformAuth({
    db: db as never,
    baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3200",
    secret: process.env.CORE_PLATFORM_AUTH_SECRET ?? "reference-console-secret-at-least-32-bytes",
    mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
    brand: { name: "Example Console", footer: "The core-platform reference console" },
  });
  const authz = createCorePlatformAuthz(auth, {
    modules: exampleDeclarations.map(({ authorization, app }) =>
      app?.license ? { ...authorization, license: app.license } : authorization,
    ),
  });
  const directory = createCorePlatformDirectory(authz, {
    modules: exampleDeclarations.flatMap(({ app }) => (app ? [app] : [])),
  });
  return createCorePlatformLicensing(directory);
}

async function main(args: string[]) {
  if (process.env.NODE_ENV === "production") {
    console.error("example:license is for development only, and refuses NODE_ENV=production.");
    return 2;
  }
  switch (args[0]) {
    case "env": {
      const key = await devKey();
      console.log(`export CORE_PLATFORM_LICENSE_TEST_KEYS='${JSON.stringify(publicJwks(key))}'`);
      return 0;
    }
    case "sign":
      await sign(args.slice(1));
      return 0;
    case "notices": {
      // The reference console's licensing, without its React parts: a script can't load the console module itself.
      const result = await (await licensing()).sendNotices();
      console.log(`Sent ${result.sent} notice(s); ${result.failed} failed.`);
      return result.failed ? 1 : 0;
    }
    default:
      console.error("Usage: pnpm example:license env | sign [options] | notices");
      return 2;
  }
}

process.exit(await main(process.argv.slice(2)));
