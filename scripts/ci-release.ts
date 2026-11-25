/**
 * `pnpm ci:local --only=release` (feature 008, tasks T057 and T059, research R17 and R18): a complete release
 * rehearsal against local registries, then proof of what it published.
 *
 * 1. A scratch git repository of the snapshot, so the release commit and tags never touch this repository.
 * 2. Verdaccio for npm, `registry:3.1.1` for the image, `pypiserver/pypiserver:v2.4.3` for the Python package and a
 *    file GOPROXY for Go, all on localhost.
 * 3. `pnpm release --rehearsal`.
 * 4. Then:
 *    - the published version installs from the registry in a scratch app, which builds;
 *    - `go get` of the tagged module from the file GOPROXY, its tests and a smoke program;
 *    - the Python package installs from the local index into a fresh environment, and python/tests/e2e/smoke.py
 *      exchanges a key, verifies the token, decides a check and delivers its record against the image's console
 *      (feature 010, FR-030);
 *    - the image's manifest lists linux/amd64 and linux/arm64;
 *    - the image migrates a Postgres container, refuses to seed in production, and its console answers
 *      `/api/auth/ok`, and serves the same `openapi.json` the release wrote;
 *    - examples/product with one `docker compose up --wait`, cold and warm (SC-008): every one-off task exits 0 in
 *      order, the seeded admin signs in and opens the notes module, and the backend accepts a short-lived token;
 *    - a second rehearsal of the same version exits 1 and publishes nothing.
 */

import { TEST_MASTER_KEY } from "../tests/fixtures/trust/test-key.ts";
import { BINFMT_INSTALL, GO_MODULE, IMAGE_PATH, PACKAGE, PYTHON_PACKAGE, wheelName } from "./release.ts";
import { pythonVersion } from "./sync-python-version.ts";
import { freePort, Registry, waitFor } from "./verdaccio.ts";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

/** The rehearsal's installation key: the tests' fixed, patterned one, never a real key. */
const REHEARSAL_KEY = TEST_MASTER_KEY;

const root = resolve(import.meta.dirname, "..");

/** Pinned, not installed (research R21). */
export const REGISTRY_IMAGE = "registry:3.1.1";
export const POSTGRES_IMAGE = "postgres:18-alpine";
/** The rehearsal's Python package index (feature 010, research R19). */
export const PYPI_IMAGE = "pypiserver/pypiserver:v2.4.3";
/** The product's one-off tasks, in the order compose must run them (contracts/release.md, "Product repos"). */
export const PRODUCT_TASKS = ["platform-migrate", "product-migrate", "seed", "product-seed"] as const;
const PRODUCT_PROJECT = "core-platform-ci-product";
/** The seeded demo App's id (src/db/seed.ts). */
const DEMO_APP_ID = "019a0000-0000-7000-8000-000000000002";

type Outcome = { passed: boolean; note?: string };
type Log = { path: string; run(command: string, args: string[], cwd: string, env?: Record<string, string>): number };

class CheckFailed extends Error {}

function logger(path: string): Log {
  return {
    path,
    run(command, args, cwd, env = {}) {
      const log = openSync(path, "a");
      writeFileSync(log, `\n$ ${command} ${args.join(" ")}\n`);
      const result = spawnSync(command, args, {
        cwd,
        stdio: ["ignore", log, log],
        env: { ...process.env, CI: "true", NEXT_TELEMETRY_DISABLED: "1", ...env },
      });
      closeSync(log);
      return result.status ?? 1;
    },
  };
}

function note(log: Log, line: string) {
  writeFileSync(log.path, `\n# ${line}\n`, { flag: "a" });
  console.log(`  ${line}`);
}

function capture(command: string, args: string[], cwd = root, env: Record<string, string> = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

function must(log: Log, what: string, command: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  if (log.run(command, args, cwd, env) !== 0) throw new CheckFailed(`${what} failed`);
}

const seconds = (start: number) => Math.round((Date.now() - start) / 1000);

/**
 * Serves a file GOPROXY over HTTP, for Docker builds that reach the host's network but not its files. It's a separate
 * process, because this one blocks while `docker compose` runs.
 */
async function serveDirectory(directory: string, port: number): Promise<ChildProcess> {
  const server = `
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const base = path.resolve(process.argv[1]) + path.sep;
http.createServer((request, response) => {
  const file = path.normalize(path.join(base, decodeURIComponent(new URL(request.url, "http://x").pathname)));
  if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end();
  response.writeHead(200);
  fs.createReadStream(file).pipe(response);
}).listen(Number(process.argv[2]), "127.0.0.1");`;
  const child = spawn(process.execPath, ["-e", server, directory, String(port)], { stdio: "ignore" });
  await waitFor(`http://127.0.0.1:${port}/${GO_MODULE}/@v/list`, 15_000);
  return child;
}

/** A scratch git repository of the snapshot, on `main`, with one commit. */
function scratchRepository(log: Log, directory: string, snapshot: (destination: string) => void) {
  mkdirSync(directory, { recursive: true });
  snapshot(directory);
  const git = (...args: string[]) => must(log, `git ${args[0]}`, "git", args, directory);
  git("symbolic-ref", "HEAD", "refs/heads/main");
  // The release commit uses your git identity. Only a machine with none gets a local one, in this scratch repository.
  if (capture("git", ["var", "GIT_AUTHOR_IDENT"], directory).status !== 0) {
    git("config", "user.name", "core-platform rehearsal");
    git("config", "user.email", "rehearsal@localhost");
  }
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  git("add", "--all");
  git("commit", "--quiet", "--message", "snapshot for the release rehearsal");
}

/** Starts registry:3.1.1 on a free localhost port. */
async function startImageRegistry(log: Log, name: string): Promise<string> {
  const port = await freePort();
  must(
    log,
    "starting the image registry",
    "docker",
    ["run", "--detach", "--name", name, "--publish", `127.0.0.1:${port}:5000`, REGISTRY_IMAGE],
    root,
  );
  await waitFor(`http://127.0.0.1:${port}/v2/`, 30_000);
  return `127.0.0.1:${port}`;
}

/** Starts a pypiserver on a free localhost port that takes uploads without authentication. */
async function startPythonIndex(log: Log, name: string): Promise<string> {
  const port = await freePort();
  must(
    log,
    "starting the Python package index",
    "docker",
    [
      "run",
      "--detach",
      "--name",
      name,
      "--publish",
      `127.0.0.1:${port}:8080`,
      PYPI_IMAGE,
      "run",
      "-p",
      "8080",
      "-P",
      ".",
      "-a",
      ".",
      "/data/packages",
    ],
    root,
  );
  await waitFor(`http://127.0.0.1:${port}/simple/`, 30_000);
  return `http://127.0.0.1:${port}`;
}

/** The index lists the released wheel. */
async function checkPythonIndex(index: string, version: string) {
  const page = await request(`${index}/simple/${PYTHON_PACKAGE}/`);
  if (!page.ok || !(await page.text()).includes(wheelName(version))) {
    throw new CheckFailed(`${PYTHON_PACKAGE} ${pythonVersion(version)} isn't on the local index`);
  }
}

/**
 * Installs the released Python package from the local index into a fresh environment, with its dependencies from
 * PyPI, and runs the smoke program against a console (feature 010, task T055).
 */
function checkPythonPackage(
  log: Log,
  work: string,
  index: string,
  version: string,
  console: { base: string; issuer: string; backendCredential: string; key: string },
) {
  const env = join(work, "python-smoke");
  must(log, "a fresh Python environment", "uv", ["venv", "--quiet", "--python", "3.12", env], work);
  must(
    log,
    `installing ${PYTHON_PACKAGE} ${pythonVersion(version)} from the local index`,
    "uv",
    [
      "pip",
      "install",
      "--quiet",
      "--python",
      join(env, "bin/python"),
      "--index",
      `rehearsal=${index}/simple`,
      "--default-index",
      "https://pypi.org/simple",
      `${PYTHON_PACKAGE}==${pythonVersion(version)}`,
    ],
    work,
  );
  const result = capture(
    join(env, "bin/python"),
    [
      join(root, "python/tests/e2e/smoke.py"),
      "--base",
      console.base,
      "--issuer",
      console.issuer,
      "--backend-credential",
      console.backendCredential,
      "--key",
      console.key,
    ],
    work,
  );
  writeFileSync(log.path, `\n$ smoke.py\n${result.stdout}\n${result.stderr}\n`, { flag: "a" });
  if (result.status !== 0) throw new CheckFailed(`the Python smoke program failed: ${result.stdout || result.stderr}`);
  const answer = JSON.parse(result.stdout.split("\n").at(-1) ?? "{}") as { version?: string };
  if (answer.version !== pythonVersion(version)) {
    throw new CheckFailed(`the fresh environment imported ${answer.version}, not ${pythonVersion(version)}`);
  }
}

/** What the Python smoke program needs from the image's console: an org's service account key and a backend key. */
function smokeCredentials(log: Log, run: (args: string[]) => { status: number; stdout: string }) {
  const steps: [string, string[]][] = [
    ["org create", ["org", "create", "--name", "Smoke", "--slug", "smoke", "--owner", "smoke@example.com"]],
    ["keys sa create", ["keys", "sa", "create", "--org", "smoke", "--name", "smoke"]],
    [
      "keys create",
      ["keys", "create", "--org", "smoke", "--service-account", "smoke", "--name", "smoke", "--days", "30"],
    ],
    ["authz backend-key create", ["authz", "backend-key", "create", "--name", "Python smoke"]],
  ];
  let output = "";
  for (const [what, args] of steps) {
    const result = run(args);
    writeFileSync(log.path, `\n$ core-platform ${args.join(" ")}\n${result.stdout}\n`, { flag: "a" });
    if (result.status !== 0) throw new CheckFailed(`the image's core-platform ${what} failed`);
    output += `${result.stdout}\n`;
  }
  const key = /acp_\S+/.exec(output)?.[0];
  const backendCredential = /acb_\S+/.exec(output)?.[0];
  if (!key || !backendCredential) throw new CheckFailed("the image's CLI didn't print the created keys");
  return { key, backendCredential };
}

function rehearse(log: Log, repo: string, args: string[], env: Record<string, string>) {
  return log.run(process.execPath, [join(repo, "scripts/release.ts"), "--rehearsal", ...args], repo, env);
}

/** The installed package builds in a scratch app outside the repository, as a product would use it. */
function checkPackageInstalls(log: Log, work: string, registry: Registry, version: string) {
  const app = join(work, "scratch-app");
  const skipped =
    /(?:^|\/)(?:node_modules|\.next|e2e|brands|console|db|server|test-results|playwright\.config\.ts|assert-package\.ts|verdaccio\.yaml)$/;
  cpSync(join(root, "tests/consumer"), app, { recursive: true, filter: (source) => !skipped.test(source) });
  const manifestPath = join(app, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.dependencies[PACKAGE] = version;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  // A brand folder, as a product keeps its own (scripts/test-consumer.ts).
  const brand = join(root, "tests/consumer/brands/alpha");
  cpSync(brand, join(app, "brand"), { recursive: true });
  mkdirSync(join(app, "public/brand"), { recursive: true });
  for (const logo of readdirSync(brand).filter((file) => file.endsWith(".svg"))) {
    cpSync(join(brand, logo), join(app, "public/brand", logo));
  }
  registry.writeNpmrc(app);
  must(log, "installing the published package", "pnpm", ["install", "--no-frozen-lockfile"], app);
  const installed = JSON.parse(readFileSync(join(app, "node_modules", PACKAGE, "package.json"), "utf8")).version;
  if (installed !== version) throw new CheckFailed(`the scratch app installed ${installed}, not ${version}`);
  must(log, "building the scratch app", "pnpm", ["exec", "next", "build"], app);
}

/** `go get` of the tagged module from the file GOPROXY in a fresh module cache, its own tests, and a smoke program. */
function checkGoModule(log: Log, work: string, goproxy: string, version: string) {
  const module = join(work, "go-smoke");
  const cache = join(work, "go-modcache");
  mkdirSync(module, { recursive: true });
  writeFileSync(join(module, "go.mod"), "module smoke\n\ngo 1.26.0\n");
  writeFileSync(
    join(module, "main.go"),
    `package main

import (
	"context"
	"fmt"
	"os"

	"${GO_MODULE}/auth"
	_ "${GO_MODULE}/authz"
)

func main() {
	if _, err := auth.NewVerifier(context.Background(), auth.VerifierOptions{}); err == nil {
		fmt.Println("smoke: a verifier without an issuer was accepted")
		os.Exit(1)
	}
	fmt.Println("smoke: ok")
}
`,
  );
  const env = {
    GOPROXY: `file://${goproxy},https://proxy.golang.org`,
    GOSUMDB: "off",
    GOFLAGS: "-mod=mod",
    GOMODCACHE: cache,
    GOWORK: "off",
  };
  try {
    must(log, `go get ${GO_MODULE}@v${version}`, "go", ["get", `${GO_MODULE}@v${version}`], module, env);
    const required = capture("go", ["list", "-m", "-f", "{{.Version}}", GO_MODULE], module, env).stdout;
    if (required !== `v${version}`) throw new CheckFailed(`go get resolved ${required}, not v${version}`);
    must(log, "the Go module's own tests", "go", ["test", `${GO_MODULE}/...`], module, env);
    must(log, "the Go smoke program", "go", ["run", "."], module, env);
  } finally {
    // The module cache is read-only, so make it removable with the work directory.
    if (existsSync(cache)) capture("chmod", ["-R", "u+w", cache]);
  }
}

function checkManifest(reference: string) {
  const raw = capture("docker", ["buildx", "imagetools", "inspect", "--raw", reference]);
  if (raw.status !== 0) throw new CheckFailed(`couldn't inspect ${reference}: ${raw.stderr}`);
  const index = JSON.parse(raw.stdout) as { manifests?: { platform?: { os: string; architecture: string } }[] };
  const platforms = (index.manifests ?? []).map((entry) => `${entry.platform?.os}/${entry.platform?.architecture}`);
  for (const platform of ["linux/amd64", "linux/arm64"]) {
    if (!platforms.includes(platform)) throw new CheckFailed(`${reference} has no ${platform} image (${platforms})`);
  }
}

const digest = (reference: string) =>
  capture("docker", ["buildx", "imagetools", "inspect", reference, "--format", "{{json .Manifest.Digest}}"]).stdout;

/**
 * The image migrates a database, refuses to seed in production, and serves the console and its API description.
 * `withConsole` then runs against the running console, given its address, the URL it issues tokens for, and a way to
 * run the image's `core-platform` command against its database.
 */
async function checkImage(
  log: Log,
  reference: string,
  out: string,
  name: string,
  withConsole?: (
    base: string,
    issuer: string,
    cli: (args: string[]) => { status: number; stdout: string },
  ) => Promise<void> | void,
): Promise<string> {
  const network = `${name}-net`;
  const db = `${name}-db`;
  const consoleName = `${name}-console`;
  const url = `postgres://postgres:postgres@${db}:5432/postgres`;
  const docker = (what: string, ...args: string[]) => must(log, what, "docker", args, root);
  try {
    docker("creating a network", "network", "create", network);
    docker(
      "starting Postgres",
      "run",
      "--detach",
      "--name",
      db,
      "--network",
      network,
      "--env",
      "POSTGRES_PASSWORD=postgres",
      POSTGRES_IMAGE,
    );
    let ready = false;
    for (let attempt = 0; !ready && attempt < 60; attempt++) {
      ready = capture("docker", ["exec", db, "pg_isready", "-U", "postgres"]).status === 0;
      if (!ready) await new Promise((done) => setTimeout(done, 1000));
    }
    if (!ready) throw new CheckFailed("Postgres didn't start");
    docker(
      "the image's core-platform migrate",
      "run",
      "--rm",
      "--network",
      network,
      "--env",
      `DATABASE_URL=${url}`,
      reference,
      "core-platform",
      "migrate",
    );
    const seed = log.run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        network,
        "--env",
        `DATABASE_URL=${url}`,
        "--env",
        "CORE_PLATFORM_ALLOW_SEED=true",
        reference,
        "core-platform",
        "seed",
      ],
      root,
    );
    if (seed === 0) throw new CheckFailed("the image seeded in production");
    const orgs = capture("docker", [
      "exec",
      db,
      "psql",
      "-U",
      "postgres",
      "-tAc",
      "select count(*) from core_platform.orgs",
    ]).stdout;
    if (orgs !== "0") throw new CheckFailed(`the production image wrote seed data (${orgs} orgs)`);
    // A production console needs the installation protected with its key (docs/security.md), as a deployment does
    // once after migrating.
    const upgraded = log.run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        network,
        "--env",
        `DATABASE_URL=${url}`,
        "--env",
        `CORE_PLATFORM_MASTER_KEY=${REHEARSAL_KEY}`,
        reference,
        "core-platform",
        "trust",
        "upgrade",
      ],
      root,
    );
    if (upgraded !== 0)
      throw new CheckFailed("the image couldn't protect the installation (core-platform trust upgrade)");
    const port = await freePort();
    const base = `http://localhost:${port}`;
    docker(
      "starting the image's console",
      "run",
      "--detach",
      "--name",
      consoleName,
      "--network",
      network,
      "--publish",
      `127.0.0.1:${port}:3000`,
      "--env",
      `DATABASE_URL=${url}`,
      "--env",
      `CORE_PLATFORM_BASE_URL=${base}`,
      "--env",
      "CORE_PLATFORM_AUTH_SECRET=release-rehearsal-secret-at-least-32-bytes",
      "--env",
      `CORE_PLATFORM_MASTER_KEY=${REHEARSAL_KEY}`,
      reference,
    );
    try {
      await waitFor(`http://127.0.0.1:${port}/api/auth/ok`, 120_000);
    } catch {
      log.run("docker", ["logs", consoleName], root);
      throw new CheckFailed("the image's console didn't answer /api/auth/ok");
    }
    await withConsole?.(`http://127.0.0.1:${port}`, base, (args) =>
      capture("docker", [
        "run",
        "--rm",
        "--network",
        network,
        "--env",
        `DATABASE_URL=${url}`,
        "--env",
        `CORE_PLATFORM_MASTER_KEY=${REHEARSAL_KEY}`,
        reference,
        "core-platform",
        ...args,
      ]),
    );
    const asset = join(out, "openapi.json");
    if (!existsSync(asset)) return "no API description in this release";
    const served = await fetch(`http://127.0.0.1:${port}/api/core-platform/v1/openapi.json`);
    if (!served.ok) throw new CheckFailed(`the console's /openapi.json answered ${served.status}`);
    const same = JSON.stringify(await served.json()) === JSON.stringify(JSON.parse(readFileSync(asset, "utf8")));
    if (!same) throw new CheckFailed("the released openapi.json differs from the one the image's console serves");
    return "openapi.json matches the served description";
  } finally {
    for (const container of [consoleName, db]) capture("docker", ["rm", "--force", container]);
    capture("docker", ["network", "rm", network]);
  }
}

/** fetch, once more on a dropped connection: a pooled keep-alive socket to a container that was recreated is dead. */
async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    await new Promise((done) => setTimeout(done, 500));
    return fetch(url, init);
  }
}

/** Signs in as the seeded admin, opens the notes module in the seeded App, and calls the backend with a token. */
export async function productSignInCheck(base: string, backend: string): Promise<void> {
  const signIn = await request(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email: "admin@example.com", password: "core-platform-dev" }),
  });
  if (!signIn.ok) throw new CheckFailed(`signing in to the product console returned ${signIn.status}`);
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const page = await request(`${base}/demo-app/notes/notes`, { headers: { cookie }, redirect: "manual" });
  if (page.status !== 200) throw new CheckFailed(`the product's Notes page returned ${page.status}`);
  if (!(await page.text()).includes("Welcome")) throw new CheckFailed("the Notes page doesn't list the seeded notes");
  const exchange = await request(`${base}/api/core-platform/v1/auth/token`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ appId: DEMO_APP_ID }),
  });
  if (!exchange.ok) throw new CheckFailed(`exchanging the session for a short-lived token returned ${exchange.status}`);
  const { token } = (await exchange.json()) as { token: string };
  const anonymous = await request(`${backend}/api/whoami`);
  if (anonymous.status !== 401) throw new CheckFailed(`the backend answered ${anonymous.status} without a token`);
  const whoami = await request(`${backend}/api/whoami`, { headers: { authorization: `Bearer ${token}` } });
  if (!whoami.ok) throw new CheckFailed(`the backend refused the short-lived token (${whoami.status})`);
  const claims = (await whoami.json()) as { subjectType: string; app: string; modules: string[] };
  if (claims.subjectType !== "user" || claims.app !== DEMO_APP_ID || !claims.modules.includes("notes")) {
    throw new CheckFailed(`the backend saw unexpected claims: ${JSON.stringify(claims)}`);
  }
}

type Task = { service: string; exitCode: number; startedAt: number; finishedAt: number };

function productTasks(product: string): Task[] {
  const ids = capture("docker", ["compose", "-p", PRODUCT_PROJECT, "ps", "--all", "--quiet", ...PRODUCT_TASKS], product)
    .stdout.split("\n")
    .filter(Boolean);
  if (ids.length === 0) return [];
  const inspected = JSON.parse(capture("docker", ["inspect", ...ids]).stdout) as {
    Config: { Labels: Record<string, string> };
    State: { ExitCode: number; StartedAt: string; FinishedAt: string; Running: boolean };
  }[];
  return inspected.map((container) => ({
    service: container.Config.Labels["com.docker.compose.service"] as string,
    exitCode: container.State.Running ? -1 : container.State.ExitCode,
    startedAt: Date.parse(container.State.StartedAt),
    finishedAt: Date.parse(container.State.FinishedAt),
  }));
}

/** Every one-off task exited 0, each starting after the previous one finished. */
export function checkTaskOrder(tasks: Task[]): string | null {
  let previous: Task | undefined;
  for (const name of PRODUCT_TASKS) {
    const task = tasks.find((candidate) => candidate.service === name);
    if (!task) return `${name} didn't run`;
    if (task.exitCode !== 0) return `${name} exited ${task.exitCode}`;
    if (previous && task.startedAt < previous.finishedAt) return `${name} started before ${previous.service} finished`;
    previous = task;
  }
  return null;
}

/**
 * examples/product, copied out of the release's scratch repository (so it pins the version just released), pointed
 * at the rehearsal's registries, and brought up with one command, cold and then warm (SC-008).
 */
async function checkProduct(
  log: Log,
  work: string,
  repo: string,
  registry: Registry,
  goproxy: string,
  version: string,
) {
  const product = join(work, "product");
  cpSync(join(repo, "examples/product"), product, { recursive: true });
  const pinned = /^CORE_PLATFORM_VERSION=(.*)$/m.exec(readFileSync(join(product, ".env.example"), "utf8"))?.[1];
  if (pinned !== version) throw new CheckFailed(`the release pinned the starter to ${pinned}, not ${version}`);
  registry.writeNpmrc(join(product, "console"));
  const goproxyPort = await freePort();
  const goproxyServer = await serveDirectory(goproxy, goproxyPort);
  const [consolePort, backendPort, dbPort] = [await freePort(), await freePort(), await freePort()];
  writeFileSync(
    join(product, ".env"),
    `CORE_PLATFORM_VERSION=${version}\nCONSOLE_PORT=${consolePort}\nBACKEND_PORT=${backendPort}\nDB_PORT=${dbPort}\n`,
  );
  // The rehearsal's registries are on this machine, so the builds use the host's network to reach them. Compose reads
  // compose.override.yaml by itself, as a contributor's local override would be.
  writeFileSync(
    join(product, "compose.override.yaml"),
    `services:
  console:
    build:
      network: host
  backend:
    build:
      network: host
      args:
        GOPROXY: http://127.0.0.1:${goproxyPort},https://proxy.golang.org,direct
        GONOSUMDB: ${GO_MODULE}
`,
  );
  // Cold: no product images, no Postgres image and no build cache, as on a laptop that never ran it.
  writeFileSync(
    join(product, "compose.cold.yaml"),
    "services:\n  console:\n    build:\n      no_cache: true\n  backend:\n    build:\n      no_cache: true\n",
  );
  const compose = (args: string[], files: string[] = []) =>
    log.run("docker", ["compose", "-p", PRODUCT_PROJECT, ...files.flatMap((file) => ["-f", file]), ...args], product);
  const images = [`example-product-console:${version}`, `example-product-backend:${version}`];
  const base = `http://localhost:${consolePort}`;
  const backend = `http://127.0.0.1:${backendPort}`;
  const up = async (label: string, files: string[]) => {
    const start = Date.now();
    if (compose(["up", "--detach", "--wait", "--wait-timeout", "900"], files) !== 0) {
      compose(["logs", "--no-color"]);
      throw new CheckFailed(`docker compose up failed (${label}); see the log`);
    }
    const elapsed = seconds(start);
    const order = checkTaskOrder(productTasks(product));
    if (order) throw new CheckFailed(`${label}: ${order}`);
    await productSignInCheck(base, backend);
    return elapsed;
  };
  try {
    compose(["down", "--volumes"]);
    for (const image of [...images, POSTGRES_IMAGE]) capture("docker", ["image", "rm", "--force", image]);
    const cold = await up("cold", ["compose.yaml", "compose.override.yaml", "compose.cold.yaml"]);
    note(log, `product cold start: ${cold}s (SC-008: under 600s)`);
    if (cold >= 600) throw new CheckFailed(`the product's cold start took ${cold}s, over SC-008's 10 minutes`);
    if (compose(["down", "--volumes"]) !== 0) throw new CheckFailed("docker compose down --volumes failed");
    const warm = await up("warm", []);
    note(log, `product warm start: ${warm}s`);
    return { cold, warm };
  } finally {
    compose(["down", "--volumes"]);
    for (const image of images) capture("docker", ["image", "rm", "--force", image]);
    goproxyServer.kill();
  }
}

export async function runReleaseJob(
  work: string,
  logPath: string,
  snapshot: (destination: string) => void,
): Promise<Outcome> {
  const log = logger(logPath);
  if (!existsSync("/proc/sys/fs/binfmt_misc/qemu-aarch64") && process.arch !== "arm64") {
    return { passed: false, note: `no arm64 emulation for the image build; install it once with: ${BINFMT_INSTALL}` };
  }
  const name = `core-platform-ci-release-${process.pid}`;
  const registry = new Registry();
  // A second local registry stands in for GitHub Packages, where the package is mirrored.
  const mirror = new Registry();
  const repo = join(work, "release-repo");
  const out = join(work, "release-out");
  const goproxy = join(work, "goproxy");
  let imageRegistry = "";
  let pythonIndex = "";
  try {
    scratchRepository(log, repo, snapshot);
    must(log, "pnpm install", "pnpm", ["install", "--frozen-lockfile"], repo);
    await registry.start(work);
    await mirror.start(join(work, "mirror"));
    imageRegistry = await startImageRegistry(log, `${name}-registry`);
    pythonIndex = await startPythonIndex(log, `${name}-pypi`);
    const args = [
      "--npm-registry",
      registry.url,
      "--mirror-registry",
      mirror.url,
      "--image-registry",
      imageRegistry,
      "--python-index",
      pythonIndex,
      "--goproxy",
      goproxy,
      "--out",
      out,
    ];
    const env = { NPM_TOKEN: registry.token, MIRROR_NPM_TOKEN: mirror.token };

    const start = Date.now();
    if (rehearse(log, repo, args, env) !== 0) throw new CheckFailed("pnpm release --rehearsal failed");
    const rehearsal = seconds(start);
    const version = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version as string;
    note(log, `rehearsed v${version} in ${rehearsal}s`);

    const published = await registry.versions(PACKAGE);
    if (!published.includes(version)) throw new CheckFailed(`${PACKAGE}@${version} isn't on the local registry`);
    if (!(await mirror.versions(PACKAGE)).includes(version)) {
      throw new CheckFailed(`${PACKAGE}@${version} isn't on the local mirror`);
    }
    for (const tag of [`v${version}`, `go/v${version}`]) {
      if (capture("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], repo).status !== 0) {
        throw new CheckFailed(`the rehearsal didn't tag ${tag}`);
      }
    }
    for (const file of ["release-notes.md", ...readdirSync(out).filter((entry) => entry.endsWith(".syft.json"))]) {
      if (statSync(join(out, file)).size === 0) throw new CheckFailed(`the release's ${file} is empty`);
    }
    const reference = `${imageRegistry}/${IMAGE_PATH}:${version}`;

    checkPackageInstalls(log, work, registry, version);
    note(log, "the published package installs and builds in a scratch app");
    checkGoModule(log, work, goproxy, version);
    note(log, "go get, the module's tests and the smoke program pass");
    await checkPythonIndex(pythonIndex, version);
    checkManifest(reference);
    note(log, "the image lists linux/amd64 and linux/arm64");
    const openapi = await checkImage(log, reference, out, name, (base, issuer, cli) => {
      const credentials = smokeCredentials(log, cli);
      checkPythonPackage(log, work, pythonIndex, version, { base, issuer, ...credentials });
      note(log, `${PYTHON_PACKAGE} installs from the local index, and its smoke program passes against the image`);
    });
    note(log, `the image migrates, refuses to seed in production, and its console answers; ${openapi}`);
    const { cold, warm } = await checkProduct(log, work, repo, registry, goproxy, version);

    // A second rehearsal of the same version refuses, and publishes nothing (FR-032, FR-034).
    const pythonFiles = async () => (await (await request(`${pythonIndex}/simple/${PYTHON_PACKAGE}/`)).text()).length;
    const versions = async () => ({ npm: await registry.versions(PACKAGE), mirror: await mirror.versions(PACKAGE) });
    const before = { ...(await versions()), image: digest(reference), python: await pythonFiles() };
    const logged = readFileSync(log.path, "utf8").length;
    if (rehearse(log, repo, args, env) !== 1) {
      throw new CheckFailed("a second rehearsal of the same version didn't exit 1");
    }
    const refusal = readFileSync(log.path, "utf8").slice(logged);
    if (!refusal.includes(`v${version} is already released`) || refusal.includes("uncommitted changes")) {
      throw new CheckFailed("the second rehearsal refused for a reason other than the version being released");
    }
    const after = { ...(await versions()), image: digest(reference), python: await pythonFiles() };
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new CheckFailed("the second rehearsal published something");
    note(log, "a second rehearsal refused and published nothing");

    return {
      passed: true,
      note: `v${version}: rehearsal ${rehearsal}s; product cold ${cold}s, warm ${warm}s (SC-008); ${openapi}`,
    };
  } catch (error) {
    if (error instanceof CheckFailed) return { passed: false, note: error.message };
    writeFileSync(logPath, `\n${error instanceof Error ? error.stack : String(error)}\n`, { flag: "a" });
    return { passed: false, note: `unexpected error: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    registry.stop();
    mirror.stop();
    capture("docker", ["rm", "--force", `${name}-registry`]);
    if (pythonIndex) capture("docker", ["rm", "--force", `${name}-pypi`]);
    // buildx also keeps the pushed tags in the local image store, naming a registry that's gone now.
    if (imageRegistry) {
      const tags = capture("docker", [
        "image",
        "ls",
        "--format",
        "{{.Repository}}:{{.Tag}}",
        `${imageRegistry}/${IMAGE_PATH}`,
      ]);
      for (const tag of tags.stdout.split("\n").filter(Boolean)) capture("docker", ["image", "rm", "--force", tag]);
    }
  }
}
