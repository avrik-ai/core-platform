/**
 * Runs every test and check locally. This project doesn't use hosted CI, so this is what a change must pass before
 * it merges (constitution: Development Workflow and Quality Gates).
 *
 * It tests a copy of what git would commit, so a file git doesn't know about, or a generated file that wasn't
 * regenerated, still fails. Browser tests run in the pinned Playwright container for consistent rendering.
 *
 * Requires Docker and pnpm (`corepack enable`), plus Go for the go job and uv 0.13.0 for the python and db jobs, which
 * the preflight checks before any job starts.
 *
 * The snapshot has no git history, so jobs get CORE_PLATFORM_GIT_DIR pointing at this repository's .git, for checks
 * that compare with main or with released tags.
 *
 * Usage: node scripts/ci-local.ts [--only=check,changeset,db,go,python,consumer,e2e,auth-e2e,console-e2e,console-e2e-single,console-timings,visual,clean-checkout,release]
 */

import { runReleaseJob } from "./ci-release.ts";
import { GO_MODULES } from "./go-modules.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const JOB_NAMES = [
  "check",
  "changeset",
  "db",
  "go",
  // The Python package in python:3.12-slim and python:3.13-slim (feature 010, contracts/ci-release.md).
  "python",
  "consumer",
  "e2e",
  "auth-e2e",
  "console-e2e",
  // Feature 013: the reference console as a single-org installation, with the single-org specs.
  "console-e2e-single",
  // The console's timing targets (SC-004, SC-006), alone, so the other tests don't skew them.
  "console-timings",
  "visual",
  "clean-checkout",
  // A release rehearsal against local registries, and the product starter run from it (feature 008, scripts/ci-release.ts).
  "release",
] as const;

/** The Python versions the package supports, each a job run (feature 010, research R2). */
export const PYTHON_IMAGES = ["python:3.12-slim", "python:3.13-slim"] as const;
/** The uv version the product repos pin, and the one CI and releases use (feature 010, research R2). */
export const UV_VERSION = "0.13.0";

/** The db job runs every database test on the oldest and newest supported Postgres (research R2). */
export const POSTGRES_IMAGES = ["postgres:16-alpine", "postgres:18-alpine"] as const;
export type JobName = (typeof JOB_NAMES)[number];
export type JobResult = { job: JobName; passed: boolean; seconds: number; note?: string };

const root = resolve(import.meta.dirname, "..");
const COMPOSE_PROJECT = "core-platform-ci";
const RESULT_MARKER = "::result::";

/** Commands for jobs that run in the Playwright container. Other jobs run on this machine. */
const CONTAINER_JOBS: Partial<Record<JobName, string>> = {
  consumer: "pnpm test:consumer",
  e2e: "pnpm test:e2e --pass-with-no-tests",
  "auth-e2e": "pnpm test:auth-e2e",
  "console-e2e": "pnpm test:console-e2e",
  "console-e2e-single": "CORE_PLATFORM_ORG_MODE=single pnpm test:console-e2e",
  "console-timings": "CONSOLE_E2E_TIMINGS=1 pnpm test:console-e2e --project=chromium tests/console-e2e/timings.spec.ts",
  visual: "VISUAL=1 pnpm test:e2e --project=chromium tests/e2e/visual.spec.ts",
};

export function selectJobs(args: string[]): JobName[] {
  const only = args.find((arg) => arg.startsWith("--only="));
  if (!only) return [...JOB_NAMES];
  const names = only.slice("--only=".length).split(",").filter(Boolean);
  for (const name of names) {
    if (!JOB_NAMES.includes(name as JobName)) {
      throw new Error(`Unknown job "${name}". Jobs: ${JOB_NAMES.join(", ")}`);
    }
  }
  return JOB_NAMES.filter((name) => names.includes(name));
}

/** Reads the `::result::<job> <exit code> <seconds>` lines that the container script prints. */
export function parseContainerResults(log: string): Map<string, { code: number; seconds: number }> {
  const results = new Map<string, { code: number; seconds: number }>();
  for (const match of log.matchAll(new RegExp(`^${RESULT_MARKER}(\\S+) (\\d+) (\\d+)$`, "gm"))) {
    results.set(match[1] as string, { code: Number(match[2]), seconds: Number(match[3]) });
  }
  return results;
}

export function changesAffectPackage(changedFiles: string[]): boolean {
  return changedFiles.some((file) => /^(?:src|bin)\//.test(file));
}

/** Copies tracked and new files, leaving out anything git ignores, as a fresh checkout would have them. */
export function snapshot(destination: string) {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const file of listed.split("\0").filter(Boolean)) {
    const source = join(root, file);
    // Files deleted but not yet committed are still listed.
    const stats = lstatSync(source, { throwIfNoEntry: false });
    if (!stats) continue;
    const target = join(destination, file);
    mkdirSync(dirname(target), { recursive: true });
    if (stats.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
    else cpSync(source, target);
  }
  // Biome reads .gitignore through git.
  execFileSync("git", ["init", "--quiet"], { cwd: destination });
}

function runLogged(command: string, args: string[], cwd: string, logPath: string, env: Record<string, string> = {}) {
  const log = openSync(logPath, "a");
  writeFileSync(log, `\n$ ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      CI: "true",
      NEXT_TELEMETRY_DISABLED: "1",
      CORE_PLATFORM_GIT_DIR: join(root, ".git"),
      ...env,
    },
  });
  closeSync(log);
  return result.status ?? 1;
}

/** Waits until every one-off task's container has exited, at most 5 minutes. */
async function tasksExited(copy: string, tasks: readonly string[]): Promise<boolean> {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const listed = spawnSync(
      "docker",
      ["compose", "-p", COMPOSE_PROJECT, "ps", "-a", "--format", "{{.Service}} {{.State}}"],
      { cwd: copy, encoding: "utf8" },
    ).stdout;
    const states = new Map(
      listed
        .trim()
        .split("\n")
        .map((line) => line.trim().split(" ") as [string, string]),
    );
    if (tasks.every((task) => states.get(task) === "exited")) return true;
    await new Promise((done) => setTimeout(done, 2000));
  }
  return false;
}

function runCheckJob(copy: string, logPath: string) {
  for (const args of [["check"], ["test"], ["check:package"]]) {
    if (runLogged("pnpm", args, copy, logPath) !== 0) return { passed: false, note: `pnpm ${args[0]} failed` };
  }
  // Breaking API changes need a major changeset (feature 008, FR-027). oasdiff runs in Docker, so not in pnpm check.
  if (runLogged("node", ["scripts/check-openapi.ts"], copy, logPath) !== 0) {
    return { passed: false, note: "a breaking API change without a major changeset (scripts/check-openapi.ts)" };
  }
  return { passed: true };
}

/** Then the timing tests on their own, so the other test files don't compete with them for the CPU (004 SC-003). */
function runDbJob(copy: string, logPath: string) {
  const failed = POSTGRES_IMAGES.filter((image) =>
    ["test:db", "test:perf"].some(
      (script) => runLogged("pnpm", [script], copy, logPath, { POSTGRES_IMAGE: image }) !== 0,
    ),
  );
  return failed.length === 0
    ? { passed: true, note: POSTGRES_IMAGES.join(" and ") }
    : { passed: false, note: `failed on ${failed.join(", ")}` };
}

function runChangesetJob(logPath: string) {
  const diff = (args: string[]) => {
    const result = spawnSync("git", ["diff", "--name-only", ...args], { cwd: root, encoding: "utf8" });
    return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : [];
  };
  const changed = [...diff(["main...HEAD"]), ...diff(["HEAD"])];
  if (!changesAffectPackage(changed)) return { passed: true, note: "no changes under src/ or bin/" };
  const status = runLogged(join(root, "node_modules/.bin/changeset"), ["status", "--since=main"], root, logPath);
  return status === 0 ? { passed: true } : { passed: false, note: "add one with: pnpm changeset" };
}

/** The tools a set of jobs needs on this machine, beyond Docker and pnpm: Go for go, uv for python's lock and db's tests. */
export function requiredTools(jobs: readonly JobName[]): ("go" | "uv")[] {
  const tools: ("go" | "uv")[] = [];
  if (jobs.includes("go")) tools.push("go");
  if (jobs.includes("python") || jobs.includes("db") || jobs.includes("release")) tools.push("uv");
  return tools;
}

/** Why the machine can't run these jobs, from `go version` and `uv --version` output (null when the tool is missing). */
export function preflightProblems(
  jobs: readonly JobName[],
  versions: { go: string | null; uv: string | null },
): string[] {
  const problems: string[] = [];
  for (const tool of requiredTools(jobs)) {
    if (tool === "go" && versions.go === null) problems.push("Go isn't installed; install Go 1.26 or later");
    if (tool === "uv") {
      if (versions.uv === null) problems.push(`uv isn't installed; install uv ${UV_VERSION}`);
      else if (!versions.uv.startsWith(`uv ${UV_VERSION}`)) {
        problems.push(`uv ${UV_VERSION} is required, found "${versions.uv.trim()}"`);
      }
    }
  }
  return problems;
}

/** The host ports `docker compose up` binds by default, which the clean-checkout job starts the stack on. */
export const COMPOSE_PORTS = [3000, 3001, 5432] as const;

/** Why the selected jobs can't run while these ports are in use, such as by the development stack. */
export function portProblems(jobs: readonly JobName[], busy: readonly number[]): string[] {
  if (!jobs.includes("clean-checkout") || busy.length === 0) return [];
  return [
    `port${busy.length === 1 ? "" : "s"} ${busy.join(", ")} ${busy.length === 1 ? "is" : "are"} in use, and the clean-checkout job starts the stack on ${COMPOSE_PORTS.join(", ")}. Stop the development stack with \`docker compose stop\` (and \`docker compose start\` after), or leave the job out with --only`,
  ];
}

/** Which of the ports something on this machine is listening on. */
async function busyPorts(ports: readonly number[]): Promise<number[]> {
  const listening = (port: number) =>
    new Promise<boolean>((done) => {
      const socket = connect({ host: "127.0.0.1", port });
      socket.setTimeout(500);
      socket.once("connect", () => {
        socket.destroy();
        done(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        done(false);
      });
      socket.once("error", () => done(false));
    });
  const results = await Promise.all(ports.map(listening));
  return ports.filter((_, index) => results[index]);
}

function toolVersion(command: string, args: string[]): string | null {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

/**
 * The commands the python job runs in each image, from a read-only copy at /src (feature 010, contracts/ci-release.md):
 * the locked environment, lint, format, strict types, the tests and then the timing tests alone, the license check,
 * the build, and the built wheel in clean environments with no extra and with each extra.
 */
export function pythonJobScript(): string {
  return [
    "set -eu",
    // pyright runs on a Node it downloads, which needs libatomic; the slim images don't have it.
    "apt-get update -qq && apt-get install -y -qq --no-install-recommends libatomic1 >/dev/null",
    `pip install --quiet --root-user-action=ignore --disable-pip-version-check uv==${UV_VERSION}`,
    "cp -r /src /work && cd /work/python",
    "export UV_PYTHON_DOWNLOADS=never UV_PYTHON=/usr/local/bin/python UV_LINK_MODE=copy",
    "uv sync --locked",
    "uv run ruff check",
    "uv run ruff format --check",
    "uv run pyright",
    'uv run pytest -m "not performance"',
    "uv run pytest -m performance",
    "uv run python scripts/check_licenses.py",
    "uv build",
    "wheel=$(ls dist/*.whl)",
    'for extra in none fastapi grpc otel; do python -m venv "/tmp/env-$extra"; spec="$wheel"; [ "$extra" = none ] || spec="$wheel[$extra]"; "/tmp/env-$extra/bin/pip" install --quiet --disable-pip-version-check "$spec"; (cd /tmp && "/tmp/env-$extra/bin/python" /work/python/scripts/import_smoke.py "$extra"); done',
  ].join("\n");
}

/** The python job: the package's checks in each supported Python's image (feature 010, research R18). */
function runPythonJob(copy: string, logPath: string) {
  const failed = PYTHON_IMAGES.filter(
    (image) =>
      runLogged(
        "docker",
        [
          "run",
          "--rm",
          "--volume",
          `${copy}:/src:ro`,
          "--volume",
          "core-platform-ci-uv:/root/.cache/uv",
          image,
          "sh",
          "-c",
          pythonJobScript(),
        ],
        root,
        logPath,
      ) !== 0,
  );
  return failed.length === 0
    ? { passed: true, note: PYTHON_IMAGES.join(" and ") }
    : { passed: false, note: `failed on ${failed.join(", ")}` };
}

/**
 * The Go module on this machine: formatting, vet and tests, including the shared token, decision and license fixtures
 * (feature 003 research R15, feature 004 research R16). The Python side of those fixtures runs in the python job.
 */
function runGoJob(copy: string, logPath: string) {
  const goDir = join(copy, "go");
  const unformatted = spawnSync("gofmt", ["-l", "."], { cwd: goDir, encoding: "utf8" }).stdout.trim();
  if (unformatted) return { passed: false, note: `gofmt: ${unformatted.split("\n").join(", ")}` };
  // The main module, then each key-service module, which has its own go.mod.
  for (const module of GO_MODULES) {
    for (const args of [
      ["vet", "./..."],
      ["test", "./..."],
    ]) {
      if (runLogged("go", args, join(copy, module), logPath) !== 0) {
        return { passed: false, note: `go ${args[0]} failed in ${module}` };
      }
    }
  }
  return { passed: true };
}

/** Node comes from nodejs.org because the image has no corepack, and a volume keeps it between runs. */
function containerScript(jobs: JobName[]) {
  const steps = jobs.map(
    (job) =>
      `start=$(date +%s); ${CONTAINER_JOBS[job]}; code=$?; echo "${RESULT_MARKER}${job} $code $(( $(date +%s) - start ))"`,
  );
  return `
set -u
if [ ! -x /opt/node/bin/node ]; then
  node -e '(async () => {
    const base = "https://nodejs.org/dist/latest-v24.x/";
    const name = (await (await fetch(base)).text()).match(/node-v24[0-9.]+-linux-x64\\.tar\\.gz/)[0];
    require("fs").writeFileSync("/tmp/node.tar.gz", Buffer.from(await (await fetch(base + name)).arrayBuffer()));
  })()' && tar -xzf /tmp/node.tar.gz -C /opt/node --strip-components=1
fi
export PATH=/opt/node/bin:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable
cp -r /src /work && cd /work
git config --global --add safe.directory '*'
pnpm install --frozen-lockfile
${steps.join("\n")}
`;
}

function runContainerJobs(jobs: JobName[], copy: string, logPath: string, dockerArgs: string[] = []): JobResult[] {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const image = `mcr.microsoft.com/playwright:v${manifest.devDependencies["@playwright/test"]}-noble`;
  runLogged(
    "docker",
    [
      "run",
      "--rm",
      "--ipc=host",
      "--env",
      "CI=true",
      "--env",
      "NEXT_TELEMETRY_DISABLED=1",
      "--volume",
      `${copy}:/src:ro`,
      "--volume",
      "core-platform-ci-node:/opt/node",
      "--volume",
      "core-platform-ci-pnpm:/root/.local/share/pnpm",
      ...dockerArgs,
      image,
      "bash",
      "-c",
      containerScript(jobs),
    ],
    root,
    logPath,
  );
  const results = parseContainerResults(readFileSync(logPath, "utf8"));
  return jobs.map((job) => {
    const result = results.get(job);
    if (!result) return { job, passed: false, seconds: 0, note: "the job didn't run; see the log" };
    return { job, passed: result.code === 0, seconds: result.seconds };
  });
}

/** The jobs that run in the Playwright container next to a Postgres container. */
const DATABASE_E2E_JOBS = ["auth-e2e", "console-e2e", "console-e2e-single", "console-timings"] as const;
type DatabaseE2eJob = (typeof DATABASE_E2E_JOBS)[number];

/**
 * The authentication and console E2E tests need a real database, so the Playwright container joins a private network
 * with a Postgres container (003 research R18, 007 research R18).
 */
async function runDatabaseE2eJob(job: DatabaseE2eJob, copy: string, logPath: string): Promise<JobResult> {
  const name = `core-platform-ci-${job}-${process.pid}`;
  const docker = (args: string[]) => runLogged("docker", args, root, logPath);
  try {
    if (docker(["network", "create", name]) !== 0) {
      return { job, passed: false, seconds: 0, note: "couldn't create a Docker network" };
    }
    const started =
      docker([
        "run",
        "--detach",
        "--name",
        `${name}-db`,
        "--network",
        name,
        "--env",
        "POSTGRES_PASSWORD=postgres",
        "postgres:18-alpine",
      ]) === 0;
    let ready = false;
    for (let attempt = 0; started && !ready && attempt < 60; attempt++) {
      ready = spawnSync("docker", ["exec", `${name}-db`, "pg_isready", "-U", "postgres"]).status === 0;
      if (!ready) await new Promise((done) => setTimeout(done, 1000));
    }
    if (!ready) return { job, passed: false, seconds: 0, note: "Postgres didn't start" };
    const [result] = runContainerJobs([job], copy, logPath, [
      "--network",
      name,
      "--env",
      `DATABASE_URL=postgres://postgres:postgres@${name}-db:5432/postgres`,
    ]);
    return result ?? { job, passed: false, seconds: 0, note: "the job didn't run; see the log" };
  } finally {
    spawnSync("docker", ["rm", "--force", `${name}-db`]);
    spawnSync("docker", ["network", "rm", name]);
  }
}

/** The one-off tasks `docker compose up` must finish cleanly, in order (constitution Principle VII, feature 007 R16). */
export const CLEAN_CHECKOUT_TASKS = ["migrate", "migrate-notes", "seed", "seed-example"] as const;

/** Signs in to the seeded console as the development admin, and opens a Notes page (feature 007, SC-005). */
export async function consoleSignInCheck(base: string): Promise<{ passed: boolean; note?: string }> {
  const signIn = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email: "admin@example.com", password: "core-platform-dev" }),
  });
  if (!signIn.ok) return { passed: false, note: `signing in to the console returned ${signIn.status}` };
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const page = await fetch(`${base}/sales/notes/notes`, { headers: { cookie }, redirect: "manual" });
  return page.status === 200
    ? { passed: true }
    : { passed: false, note: `the console's Notes page returned ${page.status}` };
}

async function runCleanCheckoutJob(copy: string, logPath: string) {
  const compose = (args: string[]) => runLogged("docker", ["compose", "-p", COMPOSE_PROJECT, ...args], copy, logPath);
  try {
    if (compose(["up", "--build", "--detach", "--wait", "--wait-timeout", "300"]) !== 0) {
      return { passed: false, note: "docker compose up failed; are ports 3000, 3001 and 5432 free?" };
    }
    const response = await fetch("http://localhost:3001/components/button");
    if (!response.ok) return { passed: false, note: `the playground returned ${response.status}` };
    // The one-off tasks finished, and the demo data is there (FR-034, SC-008). `up --wait` can return while seed is
    // still running, and a running container reports exit code 0, so wait for the tasks to exit first. `compose wait`
    // can't be used: it answers "no containers" when the tasks have already exited.
    if (!(await tasksExited(copy, CLEAN_CHECKOUT_TASKS))) {
      return { passed: false, note: "a migrate or seed task didn't finish within 5 minutes" };
    }
    const signedIn = await consoleSignInCheck("http://localhost:3000");
    if (!signedIn.passed) return signedIn;
    const exits = spawnSync(
      "docker",
      ["compose", "-p", COMPOSE_PROJECT, "ps", "-a", "--format", "{{.Service}} {{.ExitCode}}"],
      {
        cwd: copy,
        encoding: "utf8",
      },
    ).stdout;
    for (const task of CLEAN_CHECKOUT_TASKS) {
      if (!new RegExp(`^${task} 0$`, "m").test(exits)) return { passed: false, note: `${task} didn't finish cleanly` };
    }
    const orgs = spawnSync(
      "docker",
      [
        "compose",
        "-p",
        COMPOSE_PROJECT,
        "exec",
        "-T",
        "db",
        "psql",
        "-U",
        "postgres",
        "-d",
        "core_platform",
        "-tAc",
        "select slug from core_platform.orgs",
      ],
      { cwd: copy, encoding: "utf8" },
    ).stdout;
    return orgs.split("\n").includes("demo")
      ? { passed: true, note: "console signed in, playground up, database migrated and seeded" }
      : { passed: false, note: "the demo org wasn't seeded" };
  } finally {
    compose(["down", "--rmi", "local", "--volumes"]);
  }
}

async function main() {
  const jobs = selectJobs(process.argv.slice(2));
  const problems = [
    ...preflightProblems(jobs, { go: toolVersion("go", ["version"]), uv: toolVersion("uv", ["--version"]) }),
    ...portProblems(jobs, jobs.includes("clean-checkout") ? await busyPorts(COMPOSE_PORTS) : []),
  ];
  if (problems.length > 0) {
    console.error(`ci-local can't start:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
    process.exit(1);
  }
  const work = mkdtempSync(join(tmpdir(), "core-platform-ci-"));
  const logs = join(tmpdir(), `core-platform-ci-logs-${process.pid}`);
  mkdirSync(logs, { recursive: true });
  const copy = join(work, "copy");
  const results: JobResult[] = [];
  const timed = async (
    job: JobName,
    action: () => Promise<{ passed: boolean; note?: string }> | { passed: boolean; note?: string },
  ) => {
    console.log(`\n▶ ${job}`);
    const start = Date.now();
    const outcome = await action();
    const result: JobResult = { job, seconds: Math.round((Date.now() - start) / 1000), ...outcome };
    results.push(result);
    console.log(
      `  ${result.passed ? "passed" : "FAILED"} in ${result.seconds}s${result.note ? ` (${result.note})` : ""}`,
    );
  };

  try {
    mkdirSync(copy);
    snapshot(copy);

    if (jobs.includes("changeset")) await timed("changeset", () => runChangesetJob(join(logs, "changeset.log")));
    // Host jobs share a separate copy, because pnpm install writes that copy's node_modules.
    const hostJobs = jobs.filter((job) => job === "check" || job === "db" || job === "go");
    if (hostJobs.length > 0) {
      const hostCopy = join(work, "host");
      mkdirSync(hostCopy);
      snapshot(hostCopy);
      const installLog = join(logs, "install.log");
      const installed = runLogged("pnpm", ["install", "--frozen-lockfile"], hostCopy, installLog) === 0;
      if (jobs.includes("check")) {
        await timed("check", () =>
          installed ? runCheckJob(hostCopy, join(logs, "check.log")) : { passed: false, note: "pnpm install failed" },
        );
      }
      if (jobs.includes("db")) {
        await timed("db", () =>
          installed ? runDbJob(hostCopy, join(logs, "db.log")) : { passed: false, note: "pnpm install failed" },
        );
      }
      if (jobs.includes("go")) await timed("go", () => runGoJob(hostCopy, join(logs, "go.log")));
    }
    if (jobs.includes("python")) await timed("python", () => runPythonJob(copy, join(logs, "python.log")));
    const inContainer = jobs.filter((job) => CONTAINER_JOBS[job] && !DATABASE_E2E_JOBS.includes(job as DatabaseE2eJob));
    if (inContainer.length > 0) {
      console.log(`\n▶ ${inContainer.join(", ")} (in the Playwright container)`);
      for (const result of runContainerJobs(inContainer, copy, join(logs, "container.log"))) {
        results.push(result);
        console.log(
          `  ${result.job}: ${result.passed ? "passed" : "FAILED"} in ${result.seconds}s${result.note ? ` (${result.note})` : ""}`,
        );
      }
    }
    for (const job of DATABASE_E2E_JOBS) {
      if (!jobs.includes(job)) continue;
      console.log(`\n▶ ${job} (in the Playwright container, with Postgres)`);
      const result = await runDatabaseE2eJob(job, copy, join(logs, `${job}.log`));
      results.push(result);
      console.log(
        `  ${job}: ${result.passed ? "passed" : "FAILED"} in ${result.seconds}s${result.note ? ` (${result.note})` : ""}`,
      );
    }
    if (jobs.includes("clean-checkout")) {
      await timed("clean-checkout", () => runCleanCheckoutJob(copy, join(logs, "clean-checkout.log")));
    }
    if (jobs.includes("release")) {
      const releaseWork = join(work, "release");
      mkdirSync(releaseWork);
      await timed("release", () => runReleaseJob(releaseWork, join(logs, "release.log"), snapshot));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const failed = results.filter((result) => !result.passed);
  if (failed.length === 0) {
    // Nothing to look into, so the logs go too; a failed run keeps them.
    rmSync(logs, { recursive: true, force: true });
    console.log(`\n${results.length} of ${results.length} jobs passed.`);
    return;
  }
  console.log(`\n${results.length - failed.length} of ${results.length} jobs passed. Logs: ${logs}`);
  console.error(`Failed: ${failed.map((result) => result.job).join(", ")}`);
  process.exit(1);
}

if (import.meta.main) await main();
