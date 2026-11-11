/**
 * Proves the package works as products use it (FR-002, FR-030): packs it, publishes it to a local registry,
 * installs a pinned version in a copy of the fixture outside this repository, and builds, type-checks and tests
 * the result. The fixture runs outside the repository because Node's upward lookup would otherwise find the root
 * node_modules and hide a dependency missing from the package.
 *
 * Usage: node scripts/test-consumer.ts
 */

import {
  assertNoCedarInBrowser,
  assertNoServerOnlyInBrowser,
  assertTarball,
  assertTreeShaking,
} from "../tests/consumer/assert-package.ts";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const DEPENDENCIES = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies as Record<
  string,
  string
>;
const DEV_DEPENDENCIES = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devDependencies as Record<
  string,
  string
>;
const bin = (name: string) => join(root, "node_modules/.bin", name);
const NOT_COPIED =
  /(?:^|\/)(?:node_modules|\.next|e2e|brands|console|db|server|playwright\.config\.ts|assert-package\.ts|verdaccio\.yaml)$/;

function run(command: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, CI: "true", ...env } });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

async function waitFor(url: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

/** Rewrites a tarball's version, optionally changing its files, so one pack can stand in for several releases. */
function retag(tarball: string, version: string, work: string, change?: (packageDir: string) => void) {
  const dir = mkdtempSync(join(work, "retag-"));
  run("tar", ["-xzf", tarball, "-C", dir], root);
  const packageDir = join(dir, "package");
  const manifestPath = join(packageDir, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.version = version;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  change?.(packageDir);
  const output = join(work, `avrik-core-platform-${version}.tgz`);
  run("tar", ["-czf", output, "-C", dir, "package"], root);
  return output;
}

/** An additive change, as a minor version would make: one new export and nothing else. */
function addAnExport(packageDir: string) {
  const barrel = join(packageDir, "src/ui/index.ts");
  writeFileSync(barrel, `${readFileSync(barrel, "utf8")}\nexport const addedInMinor = true;\n`);
}

class Registry {
  url = "";
  private process: ChildProcess | undefined;
  private npmrc = "";

  async start(work: string) {
    const port = await freePort();
    const dir = join(work, "registry");
    mkdirSync(dir, { recursive: true });
    const configPath = join(dir, "verdaccio.yaml");
    cpSync(join(root, "tests/consumer/verdaccio.yaml"), configPath);
    // An explicit address, because `localhost` resolves to IPv4 or IPv6 first depending on the machine.
    this.url = `http://127.0.0.1:${port}`;
    this.process = spawn(bin("verdaccio"), ["--config", configPath, "--listen", `127.0.0.1:${port}`], {
      stdio: "ignore",
      cwd: dir,
    });
    await waitFor(`${this.url}/-/ping`);
    // A throwaway user on this temporary registry, which is deleted with the work directory.
    const response = await fetch(`${this.url}/-/user/org.couchdb.user:consumer-test`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "consumer-test", password: randomUUID() }),
    });
    if (!response.ok) throw new Error(`Could not create a registry user: ${response.status}`);
    const { token } = (await response.json()) as { token: string };
    this.npmrc = join(dir, ".npmrc");
    writeFileSync(this.npmrc, `@avrik:registry=${this.url}/\n//127.0.0.1:${port}/:_authToken=${token}\n`);
    console.log(`\nLocal registry at ${this.url}`);
  }

  publish(tarball: string) {
    run("npm", ["publish", tarball, "--registry", this.url, "--userconfig", this.npmrc, "--access", "public"], root);
  }

  writeNpmrc(directory: string) {
    writeFileSync(join(directory, ".npmrc"), `@avrik:registry=${this.url}/\n`);
  }

  stop() {
    this.process?.kill();
  }
}

function installedVersion(app: string) {
  return JSON.parse(readFileSync(join(app, "node_modules/@avrik/core-platform/package.json"), "utf8"))
    .version as string;
}

function setDependency(app: string, version: string) {
  const manifestPath = join(app, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.dependencies["@avrik/core-platform"] = version;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

async function withServer(app: string, action: (url: string) => void) {
  const port = await freePort();
  const server = spawn(join(app, "node_modules/.bin/next"), ["start", "-p", String(port)], {
    cwd: app,
    stdio: "ignore",
  });
  try {
    const url = `http://localhost:${port}`;
    await waitFor(url);
    action(url);
  } finally {
    server.kill();
  }
}

const BRANDS: Record<string, Record<string, string>> = {
  alpha: {
    name: "Alpha Product",
    logoLight: "/brand/logo-light.svg",
    logoDark: "/brand/logo-dark.svg",
    primaryLight: "#1d4ed8",
    primaryDark: "#93c5fd",
    chartLight: "#2563eb",
  },
  beta: {
    name: "Beta Product",
    logoLight: "/brand/logo-light.svg",
    logoDark: "/brand/logo-dark.svg",
    primaryLight: "#15803d",
    primaryDark: "#86efac",
    chartLight: "#16a34a",
  },
};

/** Puts one brand folder in place, as a product would keep its own. */
function installBrand(app: string, id: string) {
  const source = join(root, "tests/consumer/brands", id);
  rmSync(join(app, "brand"), { recursive: true, force: true });
  rmSync(join(app, ".next"), { recursive: true, force: true });
  cpSync(source, join(app, "brand"), { recursive: true });
  mkdirSync(join(app, "public/brand"), { recursive: true });
  for (const logo of readdirSync(source).filter((name) => name.endsWith(".svg"))) {
    cpSync(join(source, logo), join(app, "public/brand", logo));
  }
}

function buildAndCheck(app: string) {
  run("pnpm", ["exec", "next", "build"], app);
  run("pnpm", ["exec", "tsc", "--noEmit", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes"], app);
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "core-platform-consumer-"));
  const registry = new Registry();
  try {
    const packDir = join(work, "pack");
    run("pnpm", ["pack", "--pack-destination", packDir], root);
    const packed = readdirSync(packDir).find((name) => name.endsWith(".tgz"));
    if (!packed) throw new Error("pnpm pack produced no tarball");
    const tarball = join(packDir, packed);
    assertTarball(tarball);

    await registry.start(work);
    registry.publish(retag(tarball, "1.0.0", work));

    const app = join(work, "app");
    cpSync(join(root, "tests/consumer"), app, { recursive: true, filter: (source) => !NOT_COPIED.test(source) });
    registry.writeNpmrc(app);
    setDependency(app, "1.0.0");
    run("pnpm", ["install", "--no-frozen-lockfile"], app);

    // A pinned product keeps its version after a newer one is published (US1 scenario 3).
    registry.publish(retag(tarball, "1.0.1", work));
    run("pnpm", ["install", "--no-frozen-lockfile"], app);
    if (installedVersion(app) !== "1.0.0") throw new Error(`Pinned version moved to ${installedVersion(app)}`);
    console.log("\nPinned version stayed on 1.0.0 after 1.0.1 was published");

    // The same installed version under two brands, with no package changes (FR-014, SC-003).
    for (const [index, id] of Object.keys(BRANDS).entries()) {
      installBrand(app, id);
      if (index === 0) {
        buildAndCheck(app);
        assertTreeShaking(app);
      } else {
        run("pnpm", ["exec", "next", "build"], app);
      }
      await withServer(app, (url) => {
        const specs = index === 0 ? ["modes", "brands"] : ["brands"];
        run(bin("playwright"), ["test", "--config", "tests/consumer/playwright.config.ts", ...specs], root, {
          CONSUMER_URL: url,
          EXPECTED_BRAND: JSON.stringify(BRANDS[id]),
        });
      });
    }

    // A minor upgrade needs no code changes (SC-010).
    registry.publish(retag(tarball, "1.1.0", work, addAnExport));
    setDependency(app, "1.1.0");
    run("pnpm", ["install", "--no-frozen-lockfile"], app);
    if (installedVersion(app) !== "1.1.0") throw new Error(`Upgrade installed ${installedVersion(app)}`);
    installBrand(app, "alpha");
    buildAndCheck(app);
    console.log("\nUpgraded from 1.0.0 to 1.1.0 with no code changes");

    // Every build above ran without drizzle-orm or pg, the optional peers that only ./db needs (research R18).
    // A server module using ./db type-checks with drizzle-orm alone, and a deploy script runs through tsx (FR-022).
    mkdirSync(join(app, "lib"), { recursive: true });
    cpSync(join(root, "tests/consumer/db/platform-db.ts"), join(app, "lib/platform-db.ts"));
    run("pnpm", ["add", `drizzle-orm@${DEV_DEPENDENCIES["drizzle-orm"]}`], app);
    run("pnpm", ["exec", "tsc", "--noEmit", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes"], app);
    console.log("\nA server module using ./db type-checks with drizzle-orm installed and pg missing");
    cpSync(join(root, "tests/consumer/db/deploy.ts"), join(app, "deploy.ts"));
    run("pnpm", ["add", `pg@${DEV_DEPENDENCIES.pg}`, `tsx@${DEV_DEPENDENCIES.tsx}`], app);
    const deploy = spawnSync(join(app, "node_modules/.bin/tsx"), ["deploy.ts"], {
      cwd: app,
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: "postgres://consumer@127.0.0.1:9/none" },
    });
    if (deploy.status !== 0 || !deploy.stdout.includes("deploy: connection refused")) {
      throw new Error(`The deploy script didn't load the package through tsx:\n${deploy.stdout}${deploy.stderr}`);
    }
    console.log("A deploy script loads migrateCorePlatform through tsx");

    // Every build above also ran without better-auth, which only ./server needs. A product's auth setup type-checks
    // once the optional Better Auth peers are installed (feature 003).
    cpSync(join(root, "tests/consumer/server/auth.ts"), join(app, "lib/auth.ts"));
    run(
      "pnpm",
      [
        "add",
        `better-auth@${DEV_DEPENDENCIES["better-auth"]}`,
        `@better-auth/sso@${DEV_DEPENDENCIES["@better-auth/sso"]}`,
        `@better-auth/scim@${DEV_DEPENDENCIES["@better-auth/scim"]}`,
        `@types/pg@${DEV_DEPENDENCIES["@types/pg"]}`,
      ],
      app,
    );
    run("pnpm", ["exec", "tsc", "--noEmit", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes"], app);
    console.log("\nA server module using ./server type-checks with the Better Auth peers installed");

    // Authorization (feature 004): cedar-wasm is an optional peer, so every build above ran without it. With it
    // installed, a product's authz setup type-checks, and an app mounting it builds with serverExternalPackages and
    // ships no Cedar to the browser.
    cpSync(join(root, "tests/consumer/server/authz.ts"), join(app, "lib/authz.ts"));
    // Feature 005: the directory, with sesMailer type-checking while @aws-sdk/client-sesv2 isn't installed.
    cpSync(join(root, "tests/consumer/server/directory.ts"), join(app, "lib/directory.ts"));
    // Feature 006: cloud accounts, type-checking and building while the AWS SDK clients aren't installed.
    cpSync(join(root, "tests/consumer/server/cloud.ts"), join(app, "lib/cloud.ts"));
    run("pnpm", ["add", `zod@${DEPENDENCIES.zod}`], app);
    run("pnpm", ["add", `@cedar-policy/cedar-wasm@${DEV_DEPENDENCIES["@cedar-policy/cedar-wasm"]}`], app);
    run("pnpm", ["exec", "tsc", "--noEmit", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes"], app);
    const apiRoute = join(app, "app/api/core-platform/v1/[...path]");
    mkdirSync(apiRoute, { recursive: true });
    cpSync(join(root, "tests/consumer/server/authz-app/route.ts"), join(apiRoute, "route.ts"));
    mkdirSync(join(app, "app/reports"), { recursive: true });
    cpSync(join(root, "tests/consumer/server/authz-app/page.tsx"), join(app, "app/reports/page.tsx"));
    run("pnpm", ["exec", "next", "build"], app);
    assertNoCedarInBrowser(app);
    console.log(
      "A console using authorization, the directory and cloud accounts builds, and its browser chunks contain no Cedar",
    );

    // Feature 007: a product's console, as contracts/console.md lists its files, replaces the fixture's routes. It
    // uses createConsole, defineModule and a brand with every field, and a client component importing ./platform.
    rmSync(join(app, "app"), { recursive: true, force: true });
    rmSync(join(app, ".next"), { recursive: true, force: true });
    cpSync(join(root, "tests/consumer/console"), app, {
      recursive: true,
      filter: (source) => !source.endsWith("README.md"),
    });
    // The module's icon comes from lucide-react, which a product depends on itself.
    run("pnpm", ["add", `lucide-react@${DEPENDENCIES["lucide-react"]}`], app);
    buildAndCheck(app);
    assertNoCedarInBrowser(app);
    assertNoServerOnlyInBrowser(app);
    console.log("A product console with createConsole, defineModule and every brand field builds and type-checks");

    console.log("\ntest-consumer: passed");
  } finally {
    registry.stop();
    if (!process.env.KEEP_CONSUMER) rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
