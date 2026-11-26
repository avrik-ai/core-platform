/**
 * `pnpm release`: releases the package, the Go module, the Python package, the image and the API description with one
 * version. Tests and versioning run on the maintainer's machine; the release workflow only publishes, from the tag.
 *
 * Preflight refuses, publishing nothing, with every reason it finds. Then each step checks whether it's already done,
 * so running the command again after a failure finishes only what's missing:
 *
 * 1. `pnpm ci:local` (not in a rehearsal, and not when resuming).
 * 2. `changeset version`, the starter's pins (examples/product), python/pyproject.toml's version
 *    (scripts/sync-python-version.ts), the API description (`pnpm api:generate`), the commit `chore: release vX.Y.Z`
 *    with your git identity, and the tags `vX.Y.Z`, `go/vX.Y.Z` and one per Go key-service module.
 * 3. Build every artifact before publishing any: the npm tarball, the Python sdist and wheel, and the image. A failure
 *    stops here, with nothing published.
 * 4. The npm package's very first version, with npm's two-factor approval: npm only lets a trusted publisher be added
 *    to a package that exists. Later versions are the release workflow's.
 * 5. The image for linux/amd64 and linux/arm64, tagged `X.Y.Z`, `X.Y` and `latest`. `X.Y.Z` is never overwritten.
 * 6. `git push` of `main` and the tags. Pushing the go/ tags releases the Go modules.
 * 7. The release workflow (.github/workflows/release.yml), which the `vX.Y.Z` tag starts, publishes npm and PyPI with
 *    Trusted Publishing, so no token is stored anywhere, mirrors the package to GitHub Packages for projects that also
 *    install the enterprise edition, and creates the GitHub release. This command follows its run, then checks each
 *    package is there. The workflow runs no tests: step 1 did.
 *
 * `--rehearsal` targets local registries and does every step here instead, the workflow's too: npm, the mirror
 * (`--mirror-registry`, if given), the Python package, a file GOPROXY in place of the push, and the release's notes and
 * assets in `--out`. It skips the branch checks, the credential checks and `ci:local`. `pnpm ci:local --only=release`
 * runs one end to end. In a rehearsal, NPM_TOKEN and MIRROR_NPM_TOKEN are the local registries' tokens; without
 * NPM_TOKEN, the rehearsal registers a throwaway user.
 *
 * `--skip=image` or `--skip=python` (or both, comma-separated) leaves those out of the release.
 *
 * Changesets' prerelease mode (`pnpm changeset pre enter next`) releases versions such as `0.1.0-next.0`, published
 * under the `next` dist-tag; a prerelease may go out before Avrik's first license public key exists.
 *
 * GH names the GitHub CLI command, for example `GH="mise exec gh@2.81.0 -- gh"`; it defaults to `gh`.
 *
 * Usage: pnpm release [--skip=image,python] [--rehearsal [--npm-registry <url>] [--mirror-registry <url>]
 *                      [--image-registry <host:port>] [--python-index <url>] [--goproxy <dir>] [--out <dir>]]
 * Exit codes: 0 released, 1 refused or failed, 2 usage.
 */

import { licenseKeysProblem, pythonKeysProblem } from "./check-license-keys.ts";
import { goTags } from "./go-modules.ts";
import { pythonVersion } from "./sync-python-version.ts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const PACKAGE = "@avrik-ai/core-platform";
export const GO_MODULE = "github.com/avrik-ai/core-platform/go";
export const PUBLIC_NPM = "https://registry.npmjs.org";
/** GitHub Packages' npm registry, where the package is mirrored for projects that also install the edition. */
export const GITHUB_PACKAGES = "https://npm.pkg.github.com";
/** Parts of a release `--skip` can leave out. */
export const SKIPPABLE = ["image", "python"] as const;
export type Skippable = (typeof SKIPPABLE)[number];
export const PUBLIC_IMAGE = "ghcr.io/avrik-ai/core-platform";
export const IMAGE_PATH = "avrik-ai/core-platform";
export const PLATFORMS = ["linux/amd64", "linux/arm64"] as const;
export const SYFT_IMAGE = "anchore/syft:v1.55.0";
export const BINFMT_INSTALL = "docker run --privileged --rm tonistiigi/binfmt --install arm64";
export const IMAGE_DESCRIPTION = "The core-platform reference console and its migrate and seed commands";
/** The Python package (feature 010), released with the same version. */
export const PYTHON_PACKAGE = "avrik-core-platform";
export const PUBLIC_PYTHON_INDEX = "https://upload.pypi.org/legacy/";
/** The uv version the release and CI use (feature 010, research R2). */
export const UV_VERSION = "0.13.0";

export const USAGE = `Usage:
  pnpm release                 a public release: npm and GitHub Packages, PyPI, ghcr.io, the go/ tag and a GitHub release
  pnpm release --skip=image    the same without the image (or --skip=python, or --skip=image,python)
  pnpm release --rehearsal     the same against local registries
    [--npm-registry <url>] [--mirror-registry <url>] [--image-registry <host:port>] [--python-index <url>]
    [--goproxy <dir>] [--out <dir>]`;

export type ReleaseOptions = {
  rehearsal: boolean;
  /** The npm registry, with no trailing slash. */
  npmRegistry: string;
  /** Where the same tarball is mirrored (GitHub Packages), with no trailing slash; null for none. */
  mirrorRegistry: string | null;
  /** Parts left out of this release. */
  skip: Skippable[];
  /** The image repository, such as ghcr.io/avrik-ai/core-platform. */
  imageRepository: string;
  /** Where the Python package is uploaded: PyPI's upload URL, or a rehearsal's local index (pypiserver). */
  pythonIndex: string;
  /** A rehearsal's file GOPROXY directory. */
  goproxy: string;
  /** Where a rehearsal writes the GitHub release's notes and assets. A public release uses a temporary folder. */
  out: string;
};

export function parseArgs(args: string[], cwd = process.cwd()): ReleaseOptions | { error: string } {
  const values: Partial<Record<string, string>> = {};
  let rehearsal = false;
  const valued = [
    "--npm-registry",
    "--mirror-registry",
    "--image-registry",
    "--python-index",
    "--goproxy",
    "--out",
    "--skip",
  ];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string;
    if (arg === "--rehearsal") {
      rehearsal = true;
      continue;
    }
    const [flag, inline] = arg.split("=", 2) as [string, string | undefined];
    if (!valued.includes(flag)) return { error: `Unknown argument ${arg}` };
    const value = inline ?? args[++index];
    if (!value || value.startsWith("--")) return { error: `${flag} needs a value` };
    values[flag] = value;
  }
  const rehearsalOnly = Object.keys(values).filter((flag) => flag !== "--skip");
  if (!rehearsal && rehearsalOnly.length > 0) {
    return { error: `${rehearsalOnly.join(", ")} only apply to --rehearsal` };
  }
  const skip = (values["--skip"] ?? "").split(",").filter(Boolean);
  const unknown = skip.filter((part) => !(SKIPPABLE as readonly string[]).includes(part));
  if (unknown.length > 0) return { error: `--skip takes ${SKIPPABLE.join(", ")}, not ${unknown.join(", ")}` };
  const mirrorRegistry = values["--mirror-registry"];
  if (mirrorRegistry && !/^https?:\/\//.test(mirrorRegistry)) return { error: "--mirror-registry takes a URL" };
  const imageRegistry = values["--image-registry"];
  if (imageRegistry && !/^[\w.-]+(?::\d+)?$/.test(imageRegistry)) {
    return { error: "--image-registry takes host:port, such as 127.0.0.1:5000" };
  }
  const npmRegistry = values["--npm-registry"];
  if (npmRegistry && !/^https?:\/\//.test(npmRegistry)) return { error: "--npm-registry takes a URL" };
  const pythonIndex = values["--python-index"];
  if (pythonIndex && !/^https?:\/\//.test(pythonIndex)) return { error: "--python-index takes a URL" };
  const out = resolve(cwd, values["--out"] ?? (rehearsal ? join(tmpdir(), "core-platform-rehearsal") : ""));
  return {
    rehearsal,
    npmRegistry: (npmRegistry ?? (rehearsal ? "http://127.0.0.1:4873" : PUBLIC_NPM)).replace(/\/+$/, ""),
    mirrorRegistry: (mirrorRegistry ?? (rehearsal ? null : GITHUB_PACKAGES))?.replace(/\/+$/, "") ?? null,
    skip: [...new Set(skip)] as Skippable[],
    imageRepository: rehearsal ? `${imageRegistry ?? "127.0.0.1:5000"}/${IMAGE_PATH}` : PUBLIC_IMAGE,
    pythonIndex: (pythonIndex ?? (rehearsal ? "http://127.0.0.1:8090" : PUBLIC_PYTHON_INDEX)).replace(/\/*$/, "/"),
    goproxy: resolve(cwd, values["--goproxy"] ?? join(out, "goproxy")),
    out,
  };
}

/** What preflight and the done checks ask of git, the registries, Docker and the machine. Tests pass fakes. */
export type Probes = {
  branch(): string;
  /** `git status --porcelain` lines. */
  uncommitted(): string[];
  head(): string;
  headParent(): string | null;
  headSubject(): string;
  /** Fetches origin/main and returns its commit, or null when it can't. */
  originMain(): string | null;
  /** The commit a local tag points at, or null. */
  tagCommit(tag: string): string | null;
  remoteTag(tag: string): boolean;
  gitIdentity(): boolean;
  packageVersion(): string;
  /** The version the pending changesets give, or null when none are pending. */
  pendingVersion(): string | null;
  /** Throws when the registry can't answer. */
  npmPublished(version: string): Promise<boolean>;
  npmLoggedIn(): boolean;
  /** Whether the version is on the mirror. Throws when the mirror can't answer. */
  mirrorPublished(version: string): Promise<boolean>;
  /** Whether npm has the package at all, in any version. Throws when the registry can't answer. */
  npmPackageExists(): Promise<boolean>;
  /** The latest run of the release workflow for a tag, or null when none has started. */
  workflowRun(tag: string): { id: number; status: string; conclusion: string | null; url: string } | null;
  /** Why the version can't be released with the license public keys as they are, or null (scripts/check-license-keys.ts). */
  licenseKeysProblem(version: string): string | null;
  /** Whether the Python package's version is on the index. Throws when the index can't answer. */
  pythonPublished(version: string): Promise<boolean>;
  /** `uv --version`, or null when uv isn't installed. */
  uvVersion(): string | null;
  /** python/pyproject.toml's version. */
  pythonPackageVersion(): string | null;
  /** Throws on any error other than "not found". */
  imageExists(reference: string): boolean;
  ghcrLoggedIn(): boolean;
  githubLoggedIn(): boolean;
  githubRelease(tag: string): boolean;
  goproxyHas(version: string): boolean;
  assetsWritten(version: string): boolean;
  /** Emulation for the platform the machine isn't. */
  emulation(): boolean;
  licenses(): { ok: boolean; message: string };
};

export const STEPS = [
  "ci",
  "version",
  "build",
  "npm",
  "mirror",
  "python",
  "image",
  "push",
  "github",
  "workflow",
] as const;

/** The release workflow, `.github/workflows/release.yml`, which publishes a public release from its tag. */
export const RELEASE_WORKFLOW = "release.yml";

/** Steps the release workflow does in a public release, with no token stored anywhere (npm and PyPI Trusted Publishing). */
export const WORKFLOW_STEPS = ["npm", "mirror", "python", "github"] as const satisfies readonly Step[];
export type Step = (typeof STEPS)[number];

export type Plan = {
  version: string;
  /** HEAD is already this version's release commit, so the run picks up where an earlier one stopped. */
  resume: boolean;
  done: Record<Step, boolean>;
  /** Steps `--skip` or a missing mirror leave out; they count as done. */
  skipped: Step[];
  /** Steps the release workflow does (a public release); they count as done here, and the workflow step checks them. */
  remote: Step[];
};

export type Preflight = { plan: Plan; refusals: [] } | { plan: Plan | null; refusals: string[] };

export const releaseSubject = (version: string) => `chore: release v${version}`;

export async function preflight(options: ReleaseOptions, probes: Probes): Promise<Preflight> {
  const refusals: string[] = [];
  const head = probes.head();
  const packageVersion = probes.packageVersion();
  const resume = probes.headSubject() === releaseSubject(packageVersion);

  if (!options.rehearsal) {
    const branch = probes.branch();
    if (branch !== "main") refusals.push(`The branch is ${branch}, not main.`);
  }
  const uncommitted = probes.uncommitted();
  if (uncommitted.length > 0) {
    refusals.push(
      `There are uncommitted changes (${uncommitted.slice(0, 5).join(", ")}${uncommitted.length > 5 ? ", …" : ""}). ` +
        "Commit or stash them. If an earlier release stopped after `changeset version`, discard its changes with " +
        "`git checkout -- . && git clean -fd .changeset` and run it again.",
    );
  }
  let originMain: string | null = null;
  if (!options.rehearsal) {
    originMain = probes.originMain();
    if (!originMain) refusals.push("Couldn't fetch origin/main.");
    else if (resume ? originMain !== head && originMain !== probes.headParent() : originMain !== head) {
      refusals.push("HEAD isn't equal to origin/main. Pull, or push your commits through review, first.");
    }
  }

  let version: string | null = packageVersion;
  if (!resume) {
    version = probes.pendingVersion();
    if (!version) refusals.push("No changesets are pending. Add one with `pnpm changeset`.");
  }
  if (!version) return { plan: null, refusals };

  const tag = `v${version}`;
  const goTag = `go/v${version}`;
  const image = `${options.imageRepository}:${version}`;
  const done: Record<Step, boolean> = {
    ci: options.rehearsal || resume,
    version: resume && [tag, ...goTags(version)].every((name) => probes.tagCommit(name) === head),
    build: false,
    npm: false,
    mirror: false,
    python: false,
    image: false,
    push: false,
    github: false,
    workflow: options.rehearsal,
  };
  try {
    done.npm = await probes.npmPublished(version);
  } catch (error) {
    refusals.push(`Couldn't check ${options.npmRegistry} for ${PACKAGE}@${version}: ${message(error)}`);
  }
  const skipped: Step[] = [...options.skip];
  if (!options.mirrorRegistry) skipped.push("mirror");
  for (const step of skipped) done[step] = true;
  // A public release's packages are published by the release workflow. npm needs the package to exist before a
  // trusted publisher can be added, so its very first version is published here, with npm's two-factor approval.
  const remote: Step[] = [];
  if (!options.rehearsal) {
    let exists = true;
    try {
      exists = await probes.npmPackageExists();
    } catch (error) {
      refusals.push(`Couldn't check ${options.npmRegistry} for ${PACKAGE}: ${message(error)}`);
    }
    for (const step of WORKFLOW_STEPS) {
      if (skipped.includes(step) || (step === "npm" && !exists)) continue;
      remote.push(step);
    }
  }
  if (options.mirrorRegistry && options.rehearsal) {
    try {
      done.mirror = await probes.mirrorPublished(version);
    } catch (error) {
      refusals.push(`Couldn't check ${options.mirrorRegistry} for ${PACKAGE}@${version}: ${message(error)}`);
    }
  }
  if (!skipped.includes("python")) {
    try {
      done.python = await probes.pythonPublished(version);
    } catch (error) {
      refusals.push(`Couldn't check ${pythonIndexName(options)} for ${PYTHON_PACKAGE} ${version}: ${message(error)}`);
    }
  }
  if (!skipped.includes("image")) {
    try {
      done.image = probes.imageExists(image);
    } catch (error) {
      refusals.push(`Couldn't check whether ${image} exists: ${message(error)}`);
    }
  }
  done.push = options.rehearsal
    ? probes.goproxyHas(version)
    : [tag, ...goTags(version)].every((name) => probes.remoteTag(name)) && originMain === head;
  done.github = options.rehearsal ? probes.assetsWritten(version) : probes.githubRelease(tag);
  if (!options.rehearsal) {
    const run = probes.workflowRun(tag);
    done.workflow =
      run?.conclusion === "success" || (done.npm && (skipped.includes("python") || done.python) && done.github);
  }
  const published = { npm: done.npm, python: done.python };
  for (const step of remote) done[step] = true;
  // Everything is built before anything is published, so nothing is left to build once every artifact is out, or,
  // in a public release, once the tags are pushed and the workflow builds them.
  const packagesOut = published.npm && (skipped.includes("python") || published.python);
  done.build = options.rehearsal
    ? done.npm && done.mirror && done.python && done.image
    : (packagesOut || done.push) && done.image;

  if (!resume) {
    if (published.npm) refusals.push(`${PACKAGE}@${version} is already on ${options.npmRegistry}.`);
    if (done.mirror && options.rehearsal && !skipped.includes("mirror")) {
      refusals.push(`${PACKAGE}@${version} is already on ${options.mirrorRegistry}.`);
    }
    if (published.python && !skipped.includes("python")) {
      refusals.push(`${PYTHON_PACKAGE} ${version} is already on ${pythonIndexName(options)}.`);
    }
    if (done.image && !skipped.includes("image")) refusals.push(`The image ${image} already exists.`);
    if (options.rehearsal && probes.goproxyHas(version)) refusals.push(`The Go module tag ${goTag} already exists.`);
    for (const name of goTags(version)) {
      if (probes.tagCommit(name) !== null || (!options.rehearsal && probes.remoteTag(name))) {
        refusals.push(`The Go module tag ${name} already exists.`);
      }
    }
    if (probes.tagCommit(tag) !== null) refusals.push(`The tag ${tag} already exists.`);
  } else if (STEPS.every((step) => done[step])) {
    refusals.push(
      `v${version} is already released: the package, its mirror, the Python package, the image, the Go module and the release all exist, apart from what --skip leaves out.`,
    );
  }

  if (!done.version && !probes.gitIdentity()) {
    refusals.push("git has no identity for the release commit. Set user.name and user.email.");
  }
  if (!options.rehearsal) {
    if (!done.npm && !probes.npmLoggedIn()) {
      refusals.push(
        `${PACKAGE} isn't on npm yet, so its first version is published from here: run \`npm login\` first. Later versions use Trusted Publishing.`,
      );
    }
    if (!done.image && !probes.ghcrLoggedIn()) {
      refusals.push(
        "You aren't logged in to ghcr.io. Run `docker login ghcr.io` with a token that can write packages.",
      );
    }
    if (!done.workflow && !probes.githubLoggedIn()) {
      refusals.push("The GitHub CLI isn't logged in, so the release workflow can't be followed. Run `gh auth login`.");
    }
  }
  if (!skipped.includes("python") && (!done.build || !done.python)) {
    const uv = probes.uvVersion();
    if (uv === null) refusals.push(`uv isn't installed; install uv ${UV_VERSION}.`);
    else if (!uv.startsWith(`uv ${UV_VERSION}`)) refusals.push(`uv ${UV_VERSION} is required, found "${uv.trim()}".`);
  }
  // Before versioning, pnpm check keeps the two equal; afterwards, the version step has written the release's.
  const expectedPython = pythonVersion(resume ? version : packageVersion);
  const python = probes.pythonPackageVersion();
  if (python !== expectedPython) {
    refusals.push(
      `python/pyproject.toml's version is ${python ?? "missing"}, not ${expectedPython}. Run: node scripts/sync-python-version.ts`,
    );
  }
  if (!done.image && !probes.emulation()) {
    refusals.push(`There's no arm64 emulation for the image build. Install it once with: ${BINFMT_INSTALL}`);
  }
  const keys = probes.licenseKeysProblem(version);
  if (keys) refusals.push(keys);
  const licenses = probes.licenses();
  if (!licenses.ok) refusals.push(`A dependency's license is refused: ${licenses.message}`);

  const plan = { version, resume, done, skipped, remote };
  return refusals.length === 0 ? { plan, refusals: [] } : { plan, refusals };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * fetch, once more on a dropped connection: the registries close idle keep-alive sockets, and a check after a long step
 * (the builds take minutes) would otherwise reuse a dead one.
 */
async function fetchAgain(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    await new Promise((done) => setTimeout(done, 500));
    return fetch(url, init);
  }
}

const pythonIndexName = (options: ReleaseOptions) => (options.rehearsal ? options.pythonIndex : "PyPI");

/** Where a version's release on the index is described: PyPI's JSON API, or the local index's simple page. */
export function pythonVersionUrl(options: ReleaseOptions, version: string): string {
  if (!options.rehearsal) return `https://pypi.org/pypi/${PYTHON_PACKAGE}/${pythonVersion(version)}/json`;
  return `${options.pythonIndex}simple/${PYTHON_PACKAGE}/`;
}

/** The PyPI page the GitHub release links to. */
export const pypiPage = (version: string) => `https://pypi.org/project/${PYTHON_PACKAGE}/${pythonVersion(version)}/`;

/** The wheel's file name for a version: what a local index lists once it's published. */
export const wheelName = (version: string) =>
  `${PYTHON_PACKAGE.replaceAll("-", "_")}-${pythonVersion(version)}-py3-none-any.whl`;

/** The next version from the pending changesets' bumps for the package, as `changeset version` computes it. */
export function nextVersion(current: string, bumps: ("major" | "minor" | "patch" | "none")[]): string | null {
  const order = ["none", "patch", "minor", "major"];
  const bump = bumps.reduce<string>((max, next) => (order.indexOf(next) > order.indexOf(max) ? next : max), "none");
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match || bump === "none") return null;
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

type Bump = "major" | "minor" | "patch" | "none";
const BUMP_ORDER: Bump[] = ["none", "patch", "minor", "major"];
const highest = (bumps: Bump[]) =>
  bumps.reduce<Bump>((max, next) => (BUMP_ORDER.indexOf(next) > BUMP_ORDER.indexOf(max) ? next : max), "none");

/**
 * Changesets' prerelease state: its tag from `.changeset/pre.json`, and the bumps of the changesets it has already
 * released, which changesets 3 moves into `.changeset/pre/`. Null outside prerelease mode.
 */
export type PreState = { tag: string; released: Bump[] };

export function preState(root: string): PreState | null {
  const file = join(root, ".changeset/pre.json");
  if (!existsSync(file)) return null;
  const pre = JSON.parse(readFileSync(file, "utf8")) as { mode?: string; tag?: string };
  if (pre.mode !== "pre" || !pre.tag) return null;
  return { tag: pre.tag, released: pendingBumps(root, ".changeset/pre") };
}

/**
 * The next prerelease, as `changeset version` computes it in prerelease mode. The first one applies every pending bump
 * to the current version and adds `-<tag>.0`. After that, the number counts up, unless a new changeset needs a bigger
 * bump than any released so far, which moves the version and starts again at 0. Null when nothing is pending.
 */
export function nextPrerelease(current: string, pre: PreState, pending: Bump[]): string | null {
  if (highest(pending) === "none") return null;
  const match = new RegExp(`^(\\d+)\\.(\\d+)\\.(\\d+)-${pre.tag}\\.(\\d+)$`).exec(current);
  if (!match) {
    const base = nextVersion(current, [...pre.released, ...pending]);
    return base ? `${base}-${pre.tag}.0` : null;
  }
  const [major, minor, patch, count] = match.slice(1).map(Number) as [number, number, number, number];
  const before = highest(pre.released);
  const now = highest([...pre.released, ...pending]);
  if (BUMP_ORDER.indexOf(now) <= BUMP_ORDER.indexOf(before))
    return `${major}.${minor}.${patch}-${pre.tag}.${count + 1}`;
  const base = now === "major" ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
  return `${base}-${pre.tag}.0`;
}

/** The npm dist-tag a version is published under: `latest`, or its prerelease id, such as `next`. */
export const distTag = (version: string) => /^\d+\.\d+\.\d+-([a-z]+)/.exec(version)?.[1] ?? "latest";

/** The package's bumps in `.changeset/*.md`, or in another folder of changesets. */
export function pendingBumps(root: string, folder = ".changeset"): Bump[] {
  const dir = join(root, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .flatMap((name) => {
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(dir, name), "utf8"))?.[1] ?? "";
      const line = frontmatter
        .split("\n")
        .map((entry) => /^["']?(@?[\w./-]+)["']?\s*:\s*(major|minor|patch|none)\s*$/.exec(entry.trim()))
        .find((entry) => entry?.[1] === PACKAGE);
      return line ? [line[2] as "major" | "minor" | "patch" | "none"] : [];
    });
}

/** The changelog's section for a version, for the GitHub release's notes. */
export function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start === -1) return `Release v${version}.`;
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

/**
 * The product starter's pins (examples/product, research R18): `.env.example`, the console's dependency and the
 * backend's Go requirement all move to the release, so the starter on main always uses the latest version.
 */
export function pinStarter(root: string, version: string): string[] {
  const changed: string[] = [];
  const edit = (path: string, change: (text: string) => string) => {
    const file = join(root, path);
    if (!existsSync(file)) return;
    const before = readFileSync(file, "utf8");
    const after = change(before);
    if (after !== before) {
      writeFileSync(file, after);
      changed.push(path);
    }
  };
  edit("examples/product/.env.example", (text) =>
    text.replace(/^CORE_PLATFORM_VERSION=.*$/m, `CORE_PLATFORM_VERSION=${version}`),
  );
  edit("examples/product/console/package.json", (text) =>
    text.replace(/("@avrik-ai\/core-platform":\s*")[^"]*"/, `$1${version}"`),
  );
  edit("examples/product/backend/go.mod", (text) =>
    text.replace(new RegExp(`(${GO_MODULE.replaceAll(".", "\\.")}) v[^\\s]+`), `$1 v${version}`),
  );
  return changed;
}

type Run = { status: number; stdout: string; stderr: string };

function capture(command: string, args: string[], cwd: string, env: Record<string, string | undefined> = {}): Run {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

/** The GitHub CLI command: GH, split on spaces, or `gh`. */
function ghCommand(): [string, string[]] {
  const [command, ...args] = (process.env.GH ?? "gh").split(/\s+/).filter(Boolean);
  return [command ?? "gh", args];
}

export function realProbes(root: string, options: ReleaseOptions): Probes {
  const git = (...args: string[]) => capture("git", args, root);
  const [gh, ghArgs] = ghCommand();
  return {
    branch: () => git("rev-parse", "--abbrev-ref", "HEAD").stdout,
    uncommitted: () => git("status", "--porcelain").stdout.split("\n").filter(Boolean),
    head: () => git("rev-parse", "HEAD").stdout,
    headParent: () => {
      const result = git("rev-parse", "-q", "--verify", "HEAD^");
      return result.status === 0 ? result.stdout : null;
    },
    headSubject: () => git("log", "-1", "--format=%s").stdout,
    originMain: () => {
      if (git("fetch", "--quiet", "origin", "main").status !== 0) return null;
      const result = git("rev-parse", "-q", "--verify", "refs/remotes/origin/main");
      return result.status === 0 ? result.stdout : null;
    },
    tagCommit: (tag) => {
      const result = git("rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`);
      return result.status === 0 ? result.stdout : null;
    },
    remoteTag: (tag) => git("ls-remote", "--exit-code", "--tags", "origin", `refs/tags/${tag}`).status === 0,
    gitIdentity: () => git("var", "GIT_AUTHOR_IDENT").status === 0 && git("var", "GIT_COMMITTER_IDENT").status === 0,
    packageVersion: () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
    pendingVersion: () => {
      const current = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
      const pre = preState(root);
      return pre ? nextPrerelease(current, pre, pendingBumps(root)) : nextVersion(current, pendingBumps(root));
    },
    npmPublished: async (version) => {
      const response = await fetchAgain(`${options.npmRegistry}/${PACKAGE.replace("/", "%2f")}`, {
        headers: { accept: "application/json" },
      });
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`the registry answered ${response.status}`);
      const body = (await response.json()) as { versions?: Record<string, unknown> };
      return Boolean(body.versions?.[version]);
    },
    npmLoggedIn: () => capture("pnpm", ["whoami", "--registry", options.npmRegistry], root).status === 0,
    mirrorPublished: async (version) => {
      if (!options.mirrorRegistry) return false;
      const token = process.env.MIRROR_NPM_TOKEN;
      const response = await fetchAgain(`${options.mirrorRegistry}/${PACKAGE.replace("/", "%2f")}`, {
        headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`the registry answered ${response.status}`);
      const body = (await response.json()) as { versions?: Record<string, unknown> };
      return Boolean(body.versions?.[version]);
    },
    npmPackageExists: async () => {
      const response = await fetchAgain(`${options.npmRegistry}/${PACKAGE.replace("/", "%2f")}`, {
        headers: { accept: "application/json" },
      });
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`the registry answered ${response.status}`);
      return true;
    },
    workflowRun: (tag) => {
      const fields = "databaseId,headBranch,status,conclusion,url";
      const result = capture(
        gh,
        [...ghArgs, "run", "list", "--workflow", RELEASE_WORKFLOW, "--json", fields, "--limit", "30"],
        root,
      );
      if (result.status !== 0 || !result.stdout) return null;
      const runs = JSON.parse(result.stdout) as {
        databaseId: number;
        headBranch: string;
        status: string;
        conclusion: string | null;
        url: string;
      }[];
      const found = runs.find((entry) => entry.headBranch === tag);
      return found
        ? { id: found.databaseId, status: found.status, conclusion: found.conclusion || null, url: found.url }
        : null;
    },
    licenseKeysProblem: (version) => {
      const goKeys = readFileSync(join(root, "go/licensing/keys.json"), "utf8");
      const pythonKeys = readFileSync(join(root, "python/src/avrik_core_platform/licensing/keys.json"), "utf8");
      const keys = (JSON.parse(goKeys) as { keys: unknown[] }).keys;
      return pythonKeysProblem(goKeys, pythonKeys) ?? licenseKeysProblem({ keys, version });
    },
    pythonPublished: async (version) => {
      const response = await fetchAgain(pythonVersionUrl(options, version));
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`the index answered ${response.status}`);
      if (!options.rehearsal) return true;
      return (await response.text()).includes(wheelName(version));
    },
    uvVersion: () => {
      const result = capture("uv", ["--version"], root);
      return result.status === 0 ? result.stdout : null;
    },
    pythonPackageVersion: () => {
      const file = join(root, "python/pyproject.toml");
      if (!existsSync(file)) return null;
      return /^\[project\][\s\S]*?^version = "([^"]*)"$/m.exec(readFileSync(file, "utf8"))?.[1] ?? null;
    },
    imageExists: (reference) => {
      const result = capture("docker", ["buildx", "imagetools", "inspect", reference], root);
      if (result.status === 0) return true;
      if (/not found|manifest unknown|name unknown|404/i.test(result.stderr)) return false;
      throw new Error(result.stderr || `docker buildx imagetools inspect exited ${result.status}`);
    },
    ghcrLoggedIn: () => {
      const config = join(process.env.DOCKER_CONFIG ?? join(homedir(), ".docker"), "config.json");
      if (!existsSync(config)) return false;
      const parsed = JSON.parse(readFileSync(config, "utf8")) as {
        auths?: Record<string, unknown>;
        credHelpers?: Record<string, unknown>;
      };
      return Boolean(parsed.auths?.["ghcr.io"] ?? parsed.credHelpers?.["ghcr.io"]);
    },
    githubLoggedIn: () => capture(gh, [...ghArgs, "auth", "status"], root).status === 0,
    githubRelease: (tag) => capture(gh, [...ghArgs, "release", "view", tag], root).status === 0,
    goproxyHas: (version) => existsSync(join(options.goproxy, GO_MODULE, "@v", `v${version}.info`)),
    assetsWritten: (version) =>
      existsSync(join(options.out, "release-notes.md")) &&
      PLATFORMS.every((platform) => existsSync(join(options.out, sbomName(version, platform)))),
    emulation: () => {
      const needed = process.arch === "arm64" ? "qemu-x86_64" : "qemu-aarch64";
      return existsSync(`/proc/sys/fs/binfmt_misc/${needed}`);
    },
    licenses: () => {
      const result = capture(process.execPath, [join(root, "scripts/check-licenses.ts")], root);
      return { ok: result.status === 0, message: (result.stderr || result.stdout).split("\n").slice(-5).join(" ") };
    },
  };
}

export const sbomName = (version: string, platform: string) =>
  `core-platform-${version}-${platform.replace("/", "-")}.sbom.syft.json`;

class StepFailed extends Error {}

function run(command: string, args: string[], cwd: string, env: Record<string, string | undefined> = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  if (result.status !== 0)
    throw new StepFailed(`${command} ${args[0] ?? ""} exited with ${result.status ?? "a signal"}`);
}

function bin(root: string, name: string) {
  return join(root, "node_modules/.bin", name);
}

/** A rehearsal's .npmrc: everything published goes to the local registry (pnpm reads only the user config). */
async function rehearsalNpmrc(options: ReleaseOptions, work: string): Promise<string> {
  const host = new URL(options.npmRegistry).host;
  let token = process.env.NPM_TOKEN;
  if (!token) {
    const name = `rehearsal-${randomUUID().slice(0, 8)}`;
    const response = await fetch(`${options.npmRegistry}/-/user/org.couchdb.user:${name}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, password: randomUUID() }),
    });
    if (!response.ok) throw new StepFailed(`Couldn't register a user on ${options.npmRegistry} (${response.status}).`);
    token = ((await response.json()) as { token: string }).token;
  }
  const file = join(work, ".npmrc");
  writeFileSync(
    file,
    `registry=${options.npmRegistry}/\n@avrik-ai:registry=${options.npmRegistry}/\n//${host}/:_authToken=${token}\n`,
  );
  return file;
}

type Context = { root: string; options: ReleaseOptions; probes: Probes; plan: Plan; work: string };

const STEP_TITLES: Record<Step, string> = {
  ci: "Run every test and check (pnpm ci:local)",
  version: "Version, commit and tag",
  build: "Build the npm tarball, the Python package and the image, before publishing any",
  npm: "Publish the package",
  mirror: "Mirror the package to GitHub Packages",
  python: "Publish the Python package",
  image: "Build and push the image for linux/amd64 and linux/arm64",
  push: "Release the Go module",
  github: "Publish the release notes, the API description and the SBOMs",
  workflow: "Follow the release workflow, and check what it published",
};

const STEP_ACTIONS: Record<Step, (context: Context) => Promise<void> | void> = {
  ci: ({ root }) => run("pnpm", ["ci:local"], root),

  version: ({ root, probes, plan }) => {
    const { version } = plan;
    if (probes.headSubject() !== releaseSubject(version)) {
      run(bin(root, "changeset"), ["version"], root);
      const written = probes.packageVersion();
      if (written !== version) {
        throw new StepFailed(`changeset version wrote ${written}, but preflight expected ${version}.`);
      }
      const pinned = pinStarter(root, version);
      if (pinned.length > 0) console.log(`Pinned the product starter to ${version}: ${pinned.join(", ")}`);
      run(process.execPath, [join(root, "scripts/sync-python-version.ts")], root);
      // The API description carries the package's version, so it changes with every release.
      run("pnpm", ["api:generate"], root);
      run("git", ["add", "--all"], root);
      run("git", ["commit", "--quiet", "--message", releaseSubject(version)], root);
    }
    const head = probes.head();
    for (const tag of [`v${version}`, ...goTags(version)]) {
      const at = probes.tagCommit(tag);
      if (at === head) continue;
      if (at) throw new StepFailed(`The tag ${tag} already points at ${at.slice(0, 12)}, not the release commit.`);
      run("git", ["tag", "--annotate", tag, "--message", tag], root);
    }
  },

  build: ({ root, options, plan, work }) => {
    const { version } = plan;
    packTarball(root, work);
    if (!plan.skipped.includes("python")) buildPython(root);
    if (plan.skipped.includes("image")) return;
    // The image is built into the build cache only; the image step pushes it from there.
    const [major, minor] = version.split(".");
    run("docker", imageBuildArgs(root, options, version, major, minor, false), root);
  },

  npm: async ({ root, options, probes, plan, work }) => {
    if (options.rehearsal) {
      const env = { npm_config_userconfig: await rehearsalNpmrc(options, work) };
      run(bin(root, "changeset"), ["publish", "--no-git-tag"], root, env);
    } else {
      // The package's very first version: npm asks for two-factor approval. Later versions use Trusted Publishing.
      const tarball = packTarball(root, work);
      run(
        "npm",
        ["publish", tarball, "--access", "public", "--tag", distTag(plan.version), "--registry", options.npmRegistry],
        root,
      );
    }
    if (!(await probes.npmPublished(plan.version))) {
      throw new StepFailed(`${PACKAGE}@${plan.version} isn't on ${options.npmRegistry} after publishing.`);
    }
  },

  mirror: async ({ root, options, probes, plan, work }) => {
    const { version } = plan;
    const registry = options.mirrorRegistry as string;
    const token = process.env.MIRROR_NPM_TOKEN;
    if (!token) throw new StepFailed(`There's no token for ${registry}; set MIRROR_NPM_TOKEN.`);
    const tarball = packTarball(root, work);
    const userconfig = join(work, "mirror.npmrc");
    writeFileSync(userconfig, `@avrik-ai:registry=${registry}/\n//${new URL(registry).host}/:_authToken=${token}\n`);
    run(
      "npm",
      ["publish", tarball, "--registry", registry, "--tag", distTag(version), "--userconfig", userconfig],
      root,
    );
    if (!(await probes.mirrorPublished(version))) {
      throw new StepFailed(`${PACKAGE}@${version} isn't on ${registry} after publishing.`);
    }
  },

  python: async ({ root, options, probes, plan }) => {
    const { version } = plan;
    if (!existsSync(join(root, "python/dist", wheelName(version)))) buildPython(root);
    const files = readdirSync(join(root, "python/dist")).map((file) => join("dist", file));
    const credentials = options.rehearsal ? ["--username", "rehearsal", "--password", "rehearsal"] : [];
    run("uv", ["publish", "--publish-url", options.pythonIndex, ...credentials, ...files], join(root, "python"));
    if (!(await probes.pythonPublished(version))) {
      throw new StepFailed(`${PYTHON_PACKAGE} ${version} isn't on ${pythonIndexName(options)} after publishing.`);
    }
  },

  image: ({ root, options, probes, plan }) => {
    const { version } = plan;
    const repository = options.imageRepository;
    // Checked again just before pushing: X.Y.Z is never overwritten (FR-034).
    if (probes.imageExists(`${repository}:${version}`)) {
      throw new StepFailed(`${repository}:${version} appeared while releasing; it's never overwritten.`);
    }
    const [major, minor] = version.split(".");
    run("docker", imageBuildArgs(root, options, version, major, minor, true), root);
  },

  push: ({ root, options, plan }) => {
    const { version } = plan;
    if (options.rehearsal) {
      mkdirSync(options.goproxy, { recursive: true });
      run(
        "go",
        ["run", ".", "-repo", root, "-tag", `go/v${version}`, "-out", options.goproxy],
        join(root, "scripts/goproxy"),
      );
      return;
    }
    // Pushing the go/ tag is the Go module's release.
    run(
      "git",
      [
        "push",
        "--atomic",
        "origin",
        "HEAD:refs/heads/main",
        `refs/tags/v${version}`,
        ...goTags(version).map((tag) => `refs/tags/${tag}`),
      ],
      root,
    );
  },

  workflow: followWorkflow,

  github: ({ root, options, plan, work }) => {
    const { version } = plan;
    const assets = options.rehearsal ? options.out : join(work, "assets");
    mkdirSync(assets, { recursive: true });
    const changelog = join(root, "CHANGELOG.md");
    const notes = join(assets, "release-notes.md");
    const where: string[] = [
      `- npm: \`${PACKAGE}@${version}\`${distTag(version) === "latest" ? "" : ` (the \`${distTag(version)}\` tag)`}`,
    ];
    if (!plan.skipped.includes("mirror"))
      where.push("- GitHub Packages: the same package, for projects that also install the enterprise edition");
    if (!plan.skipped.includes("python")) {
      where.push(
        options.rehearsal
          ? `- Python: ${PYTHON_PACKAGE} ${pythonVersion(version)} on ${options.pythonIndex}`
          : `- Python: [${PYTHON_PACKAGE} ${pythonVersion(version)}](${pypiPage(version)})`,
      );
    }
    where.push(`- Go: \`${GO_MODULE}@v${version}\``);
    if (!plan.skipped.includes("image")) where.push(`- Image: \`${options.imageRepository}:${version}\``);
    const changes = releaseNotes(existsSync(changelog) ? readFileSync(changelog, "utf8") : "", version);
    writeFileSync(notes, `${changes}\n\n## Packages\n\n${where.join("\n")}\n`);
    const files = [notes];
    const openapi = join(root, "src/api/openapi.json");
    if (existsSync(openapi)) {
      copyFileSync(openapi, join(assets, "openapi.json"));
      files.push(join(assets, "openapi.json"));
    } else {
      console.log("src/api/openapi.json doesn't exist, so the release has no API description.");
    }
    for (const platform of plan.skipped.includes("image") ? [] : PLATFORMS) {
      const target = join(assets, sbomName(version, platform));
      writeFileSync(target, sbom(`${options.imageRepository}:${version}`, platform, options.rehearsal));
      files.push(target);
    }
    if (options.rehearsal) {
      console.log(`Wrote the release's notes and assets to ${assets}`);
      return;
    }
    const [gh, ghArgs] = ghCommand();
    run(
      gh,
      [
        ...ghArgs,
        "release",
        "create",
        `v${version}`,
        "--verify-tag",
        ...(distTag(version) === "latest" ? [] : ["--prerelease"]),
        "--title",
        `v${version}`,
        "--notes-file",
        notes,
        ...files.slice(1),
      ],
      root,
    );
  },
};

/** The npm tarball in the work folder, packed once: the npm and mirror steps publish the same bytes. */
function packTarball(root: string, work: string): string {
  const dir = join(work, "pack");
  mkdirSync(dir, { recursive: true });
  const existing = readdirSync(dir).find((file) => file.endsWith(".tgz"));
  if (existing) return join(dir, existing);
  run("pnpm", ["pack", "--pack-destination", dir], root);
  const packed = readdirSync(dir).find((file) => file.endsWith(".tgz"));
  if (!packed) throw new StepFailed("pnpm pack wrote no tarball.");
  return join(dir, packed);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Follows the release workflow's run for the tag, then checks each package it publishes. */
async function followWorkflow({ root, options, probes, plan }: Context) {
  const tag = `v${plan.version}`;
  let started = probes.workflowRun(tag);
  for (let attempt = 0; !started && attempt < 36; attempt++) {
    await sleep(5000);
    started = probes.workflowRun(tag);
  }
  if (!started) {
    throw new StepFailed(
      `No run of ${RELEASE_WORKFLOW} started for ${tag}. Check that GitHub Actions is enabled for the repository.`,
    );
  }
  console.log(`The release workflow: ${started.url}`);
  const [gh, ghArgs] = ghCommand();
  if (started.conclusion !== "success") {
    try {
      run(gh, [...ghArgs, "run", "watch", String(started.id), "--exit-status", "--interval", "10"], root);
    } catch {
      throw new StepFailed(
        `The release workflow failed: ${started.url}. Fix the cause, re-run its failed steps with \`gh run rerun ${started.id} --failed\`, then run this command again to check.`,
      );
    }
  }
  const missing: string[] = [];
  // The registries can take a moment to show a version they've just accepted.
  for (let attempt = 0; attempt < 12; attempt++) {
    missing.length = 0;
    if (!(await probes.npmPublished(plan.version))) missing.push(`${PACKAGE}@${plan.version} on npm`);
    if (!plan.skipped.includes("python") && !(await probes.pythonPublished(plan.version))) {
      missing.push(`${PYTHON_PACKAGE} ${pythonVersion(plan.version)} on PyPI`);
    }
    if (!probes.githubRelease(tag)) missing.push(`the GitHub release ${tag}`);
    if (missing.length === 0) return;
    await sleep(10_000);
  }
  throw new StepFailed(`The workflow finished, but these aren't there: ${missing.join(", ")}. See ${started.url}.`);
}

/** `uv build` of the Python package into python/dist, emptied first, so it holds this version's files only. */
function buildPython(root: string) {
  const dist = join(root, "python/dist");
  if (existsSync(dist)) for (const file of readdirSync(dist)) spawnSync("rm", ["-f", join(dist, file)]);
  run("uv", ["build", "--out-dir", "dist"], join(root, "python"));
}

/** The image's buildx arguments; `push` false builds into the cache only, so the build step fails before publishing. */
function imageBuildArgs(
  root: string,
  options: ReleaseOptions,
  version: string,
  major: string | undefined,
  minor: string | undefined,
  push: boolean,
): string[] {
  const repository = options.imageRepository;
  const created = capture("git", ["log", "-1", "--format=%cI"], root).stdout;
  const revision = capture("git", ["rev-parse", "HEAD"], root).stdout;
  return [
    "buildx",
    "build",
    "--platform",
    PLATFORMS.join(","),
    "--target",
    "runtime",
    ...(push ? ["--push"] : []),
    "--tag",
    `${repository}:${version}`,
    "--tag",
    `${repository}:${major}.${minor}`,
    "--tag",
    `${repository}:latest`,
    "--build-arg",
    `VERSION=${version}`,
    "--build-arg",
    `REVISION=${revision}`,
    "--build-arg",
    `CREATED=${created}`,
    "--annotation",
    `index:org.opencontainers.image.description=${IMAGE_DESCRIPTION}`,
    "--annotation",
    "index:org.opencontainers.image.source=https://github.com/avrik-ai/core-platform",
    "--annotation",
    "index:org.opencontainers.image.licenses=BUSL-1.1",
    "--annotation",
    `index:org.opencontainers.image.version=${version}`,
    ".",
  ];
}

/** The image's SBOM for one platform, from syft reading the pushed image. */
function sbom(reference: string, platform: string, local: boolean): string {
  const dockerConfig = process.env.DOCKER_CONFIG ?? join(homedir(), ".docker");
  const args = [
    "run",
    "--rm",
    "--network",
    "host",
    ...(local ? ["--env", "SYFT_REGISTRY_INSECURE_USE_HTTP=true"] : []),
    ...(!local && existsSync(join(dockerConfig, "config.json"))
      ? ["--volume", `${dockerConfig}:/docker-config:ro`, "--env", "DOCKER_CONFIG=/docker-config"]
      : []),
    SYFT_IMAGE,
    `registry:${reference}`,
    "--platform",
    platform,
    "--quiet",
    "--output",
    "syft-json",
  ];
  console.log(`$ docker ${args.join(" ")}`);
  const result = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new StepFailed(`syft couldn't read ${reference} for ${platform}: ${result.stderr}`);
  return result.stdout;
}

export async function release(root: string, options: ReleaseOptions, probes: Probes): Promise<number> {
  console.log(options.rehearsal ? "Release rehearsal against local registries." : "Release.");
  const checked = await preflight(options, probes);
  if (checked.refusals.length > 0 || !checked.plan) {
    console.error(`\nRefused, nothing was published${checked.plan ? ` (v${checked.plan.version})` : ""}:`);
    for (const reason of checked.refusals) console.error(`- ${reason}`);
    return 1;
  }
  const { plan } = checked;
  console.log(`\nv${plan.version}${plan.resume ? ", resuming an earlier run" : ""}.`);
  const work = mkdtempSync(join(tmpdir(), "core-platform-release-"));
  for (const step of STEPS) {
    const title = STEP_TITLES[step];
    if (plan.done[step]) {
      let reason = plan.remote.includes(step)
        ? "published by the release workflow"
        : plan.skipped.includes(step)
          ? step === "mirror"
            ? "no mirror registry"
            : "skipped (--skip)"
          : "already done";
      if (step === "ci") reason = options.rehearsal ? "skipped in a rehearsal" : "passed before versioning";
      if (step === "workflow" && options.rehearsal) reason = "not used in a rehearsal";
      console.log(`\n[${step}] ${title}: ${reason}`);
      continue;
    }
    if (options.rehearsal && step === "push") console.log(`\n[${step}] ${title}: writing the file GOPROXY`);
    else console.log(`\n[${step}] ${title}`);
    try {
      await STEP_ACTIONS[step]({ root, options, probes, plan, work });
    } catch (error) {
      console.error(`\nThe ${step} step failed: ${message(error)}`);
      console.error("Fix the cause and run the same command again. It resumes from this step.");
      return 1;
    }
  }
  console.log(`\nReleased v${plan.version}.`);
  return 0;
}

async function main() {
  const root = resolve(import.meta.dirname, "..");
  const parsed = parseArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(`${parsed.error}\n\n${USAGE}`);
    process.exit(2);
  }
  process.exit(await release(root, parsed, realProbes(root, parsed)));
}

if (import.meta.main) await main();
