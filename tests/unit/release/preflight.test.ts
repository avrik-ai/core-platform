/**
 * `scripts/release.ts`'s preflight and resume (feature 008, task T051, contracts/release.md "Preflight"). Every probe
 * is a fake, so nothing touches git, a registry or Docker.
 */
import { describe, expect, it } from "vitest";

import {
  BINFMT_INSTALL,
  distTag,
  nextPrerelease,
  nextVersion,
  type Probes,
  parseArgs,
  pendingBumps,
  pinStarter,
  preflight,
  type ReleaseOptions,
  releaseNotes,
  STEPS,
} from "../../../scripts/release.ts";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEAD = "a".repeat(40);
const PARENT = "b".repeat(40);

const PUBLIC: ReleaseOptions = {
  rehearsal: false,
  npmRegistry: "https://registry.npmjs.org",
  mirrorRegistry: "https://npm.pkg.github.com",
  skip: [],
  imageRepository: "ghcr.io/avrik-ai/core-platform",
  pythonIndex: "https://upload.pypi.org/legacy/",
  goproxy: "/unused",
  out: "/unused",
};
const REHEARSAL: ReleaseOptions = {
  rehearsal: true,
  npmRegistry: "http://127.0.0.1:4873",
  mirrorRegistry: null,
  skip: [],
  imageRepository: "127.0.0.1:5000/avrik-ai/core-platform",
  pythonIndex: "http://127.0.0.1:8090/",
  goproxy: "/tmp/goproxy",
  out: "/tmp/out",
};

/** A clean, up-to-date main with pending changesets for 0.1.0, logged in everywhere, with nothing published. */
function probes(overrides: Partial<Probes> = {}): Probes {
  return {
    branch: () => "main",
    uncommitted: () => [],
    head: () => HEAD,
    headParent: () => PARENT,
    headSubject: () => "feat: something",
    originMain: () => HEAD,
    tagCommit: () => null,
    remoteTag: () => false,
    gitIdentity: () => true,
    packageVersion: () => "0.0.0",
    pendingVersion: () => "0.1.0",
    npmPublished: async () => false,
    npmLoggedIn: () => true,
    mirrorPublished: async () => false,
    npmPackageExists: async () => true,
    workflowRun: () => null,
    pythonPublished: async () => false,
    uvVersion: () => "uv 0.13.0 (abc 2026-10-01)",
    pythonPackageVersion: () => "0.0.0",
    imageExists: () => false,
    ghcrLoggedIn: () => true,
    githubLoggedIn: () => true,
    githubRelease: () => false,
    goproxyHas: () => false,
    assetsWritten: () => false,
    emulation: () => true,
    licenses: () => ({ ok: true, message: "" }),
    ...overrides,
  };
}

/** HEAD is the release commit for 0.1.0, with both tags on it. */
const released = (overrides: Partial<Probes> = {}) =>
  probes({
    headSubject: () => "chore: release v0.1.0",
    packageVersion: () => "0.1.0",
    pendingVersion: () => null,
    originMain: () => PARENT,
    tagCommit: () => HEAD,
    pythonPackageVersion: () => "0.1.0",
    ...overrides,
  });

async function refusals(options: ReleaseOptions, fake: Probes) {
  return (await preflight(options, fake)).refusals;
}

describe("preflight refuses, publishing nothing", () => {
  it("passes a clean, up-to-date main with pending changesets", async () => {
    const result = await preflight(PUBLIC, probes());
    expect(result.refusals).toEqual([]);
    expect(result.plan).toMatchObject({ version: "0.1.0", resume: false });
    // A public release's packages are the release workflow's; everything else is still to do here.
    expect(result.plan?.remote).toEqual(["npm", "mirror", "python", "github"]);
    expect(STEPS.filter((step) => result.plan?.done[step])).toEqual(["npm", "mirror", "python", "github"]);
  });

  it("on a branch other than main", async () => {
    expect(await refusals(PUBLIC, probes({ branch: () => "feature" }))).toEqual(["The branch is feature, not main."]);
  });

  it("with uncommitted changes", async () => {
    const [reason] = await refusals(PUBLIC, probes({ uncommitted: () => [" M package.json"] }));
    expect(reason).toMatch(/uncommitted changes \( M package\.json\)/);
  });

  it("when HEAD isn't origin/main, or origin/main can't be fetched", async () => {
    expect(await refusals(PUBLIC, probes({ originMain: () => PARENT }))).toEqual([
      expect.stringMatching(/HEAD isn't equal to origin\/main/),
    ]);
    expect(await refusals(PUBLIC, probes({ originMain: () => null }))).toEqual(["Couldn't fetch origin/main."]);
  });

  it("when no changesets are pending", async () => {
    const result = await preflight(PUBLIC, probes({ pendingVersion: () => null }));
    expect(result.plan).toBeNull();
    expect(result.refusals).toEqual([expect.stringMatching(/No changesets are pending/)]);
  });

  it("when the version is already on npm, already an image tag, or already a go/ tag", async () => {
    expect(await refusals(PUBLIC, probes({ npmPublished: async () => true }))).toEqual([
      "@avrik-ai/core-platform@0.1.0 is already on https://registry.npmjs.org.",
    ]);
    expect(
      await refusals(PUBLIC, probes({ imageExists: (ref) => ref === "ghcr.io/avrik-ai/core-platform:0.1.0" })),
    ).toEqual(["The image ghcr.io/avrik-ai/core-platform:0.1.0 already exists."]);
    expect(await refusals(PUBLIC, probes({ remoteTag: (tag) => tag === "go/v0.1.0" }))).toEqual([
      "The Go module tag go/v0.1.0 already exists.",
    ]);
    expect(await refusals(PUBLIC, probes({ tagCommit: (tag) => (tag === "go/v0.1.0" ? PARENT : null) }))).toEqual([
      "The Go module tag go/v0.1.0 already exists.",
    ]);
    expect(await refusals(REHEARSAL, probes({ goproxyHas: () => true }))).toEqual([
      "The Go module tag go/v0.1.0 already exists.",
    ]);
    // Each key-service module has its own tag, checked the same way.
    expect(await refusals(PUBLIC, probes({ remoteTag: (tag) => tag === "go/keyservice/awskms/v0.1.0" }))).toEqual([
      "The Go module tag go/keyservice/awskms/v0.1.0 already exists.",
    ]);
  });

  it("when a registry can't be checked", async () => {
    const failing = probes({
      npmPublished: async () => {
        throw new Error("the registry answered 503");
      },
      imageExists: () => {
        throw new Error("unauthorized");
      },
    });
    expect(await refusals(PUBLIC, failing)).toEqual([
      expect.stringMatching(/Couldn't check https:\/\/registry\.npmjs\.org .*503/),
      expect.stringMatching(/Couldn't check whether ghcr\.io\/avrik-ai\/core-platform:0\.1\.0 exists: unauthorized/),
    ]);
  });

  it("when npm, ghcr or GitHub credentials are missing", async () => {
    // npm only matters for the package's very first version; later ones use Trusted Publishing.
    expect(await refusals(PUBLIC, probes({ npmLoggedIn: () => false }))).toEqual([]);
    expect(await refusals(PUBLIC, probes({ npmPackageExists: async () => false, npmLoggedIn: () => false }))).toEqual([
      expect.stringMatching(/isn't on npm yet, so its first version is published from here: run `npm login`/),
    ]);
    expect(await refusals(PUBLIC, probes({ ghcrLoggedIn: () => false }))).toEqual([
      expect.stringMatching(/logged in to ghcr\.io/),
    ]);
    expect(await refusals(PUBLIC, probes({ githubLoggedIn: () => false }))).toEqual([
      expect.stringMatching(/GitHub CLI isn't logged in/),
    ]);
  });

  it("when git has no identity for the release commit", async () => {
    expect(await refusals(PUBLIC, probes({ gitIdentity: () => false }))).toEqual([
      expect.stringMatching(/git has no identity/),
    ]);
  });

  it("without arm64 emulation, giving the install command", async () => {
    const [reason] = await refusals(PUBLIC, probes({ emulation: () => false }));
    expect(reason).toContain(BINFMT_INSTALL);
  });

  it("when a license is refused", async () => {
    const [reason] = await refusals(PUBLIC, probes({ licenses: () => ({ ok: false, message: "left-pad: GPL-3.0" }) }));
    expect(reason).toBe("A dependency's license is refused: left-pad: GPL-3.0");
  });

  it("lists every reason at once", async () => {
    const result = await refusals(
      PUBLIC,
      probes({
        branch: () => "x",
        npmPackageExists: async () => false,
        npmLoggedIn: () => false,
        emulation: () => false,
      }),
    );
    expect(result).toHaveLength(3);
  });

  it("skips the branch and credential checks in a rehearsal, but not the others", async () => {
    const offline = probes({
      branch: () => "snapshot",
      originMain: () => null,
      npmLoggedIn: () => false,
      ghcrLoggedIn: () => false,
      githubLoggedIn: () => false,
    });
    const result = await preflight(REHEARSAL, offline);
    expect(result.refusals).toEqual([]);
    expect(result.plan?.done.ci).toBe(true);
    expect(await refusals(REHEARSAL, probes({ uncommitted: () => ["?? x"] }))).toHaveLength(1);
    expect(await refusals(REHEARSAL, probes({ emulation: () => false }))).toHaveLength(1);
    expect(await refusals(REHEARSAL, probes({ npmPublished: async () => true }))).toEqual([
      "@avrik-ai/core-platform@0.1.0 is already on http://127.0.0.1:4873.",
    ]);
  });
});

describe("a rerun resumes from the first missing step", () => {
  it("detects the version commit and tags, and what's already published", async () => {
    const result = await preflight(PUBLIC, released({ npmPublished: async () => true }));
    expect(result.refusals).toEqual([]);
    expect(result.plan).toMatchObject({ version: "0.1.0", resume: true });
    expect(STEPS.filter((step) => result.plan?.done[step])).toEqual([
      "ci",
      "version",
      "npm",
      "mirror",
      "python",
      "github",
    ]);
  });

  it("creates missing tags when the commit exists without them", async () => {
    const result = await preflight(PUBLIC, released({ tagCommit: (tag) => (tag === "v0.1.0" ? HEAD : null) }));
    expect(result.plan?.done.version).toBe(false);
    expect(result.refusals).toEqual([]);
  });

  it("detects a pushed release", async () => {
    const result = await preflight(
      PUBLIC,
      released({
        originMain: () => HEAD,
        remoteTag: () => true,
        npmPublished: async () => true,
        mirrorPublished: async () => true,
        pythonPublished: async () => true,
        imageExists: () => true,
      }),
    );
    expect(STEPS.filter((step) => !result.plan?.done[step])).toEqual(["workflow"]);
  });

  it("detects the rehearsal's Go proxy files and written assets", async () => {
    const result = await preflight(REHEARSAL, released({ npmPublished: async () => true, goproxyHas: () => true }));
    expect(STEPS.filter((step) => !result.plan?.done[step])).toEqual(["build", "python", "image", "github"]);
  });

  it("doesn't ask for credentials or emulation that the remaining steps don't need", async () => {
    const result = await preflight(
      PUBLIC,
      released({
        npmPublished: async () => true,
        mirrorPublished: async () => true,
        pythonPublished: async () => true,
        imageExists: () => true,
        npmLoggedIn: () => false,
        uvVersion: () => null,
        ghcrLoggedIn: () => false,
        emulation: () => false,
        gitIdentity: () => false,
      }),
    );
    expect(result.refusals).toEqual([]);
  });

  it("refuses when every step is already done", async () => {
    const everything = {
      npmPublished: async () => true,
      mirrorPublished: async () => true,
      pythonPublished: async () => true,
      imageExists: () => true,
      goproxyHas: () => true,
    };
    expect(await refusals(REHEARSAL, released({ ...everything, assetsWritten: () => true }))).toEqual([
      "v0.1.0 is already released: the package, its mirror, the Python package, the image, the Go module and the release all exist, apart from what --skip leaves out.",
    ]);
    expect(
      await refusals(
        PUBLIC,
        released({ ...everything, originMain: () => HEAD, remoteTag: () => true, githubRelease: () => true }),
      ),
    ).toHaveLength(1);
  });

  it("refuses a release commit that's neither origin/main nor one ahead of it", async () => {
    expect(await refusals(PUBLIC, released({ originMain: () => "c".repeat(40) }))).toEqual([
      expect.stringMatching(/HEAD isn't equal to origin\/main/),
    ]);
  });
});

describe("arguments", () => {
  it("defaults a rehearsal to local registries", () => {
    const options = parseArgs(["--rehearsal", "--image-registry", "127.0.0.1:5999", "--out=/tmp/x"], "/repo");
    expect(options).toMatchObject({
      rehearsal: true,
      npmRegistry: "http://127.0.0.1:4873",
      imageRepository: "127.0.0.1:5999/avrik-ai/core-platform",
      out: "/tmp/x",
      goproxy: "/tmp/x/goproxy",
    });
  });

  it("publishes to npm and ghcr.io without --rehearsal", () => {
    expect(parseArgs([], "/repo")).toMatchObject({
      rehearsal: false,
      npmRegistry: "https://registry.npmjs.org",
      imageRepository: "ghcr.io/avrik-ai/core-platform",
    });
  });

  it("is a usage error to pass registries without --rehearsal, or unknown flags", () => {
    expect(parseArgs(["--npm-registry", "http://x"])).toHaveProperty("error");
    expect(parseArgs(["--rehearsal", "--force"])).toHaveProperty("error");
    expect(parseArgs(["--rehearsal", "--out"])).toHaveProperty("error");
    expect(parseArgs(["--rehearsal", "--image-registry", "http://127.0.0.1:5000"])).toHaveProperty("error");
  });
});

describe("versions, notes and the starter's pins", () => {
  it("computes the next version as changeset version does", () => {
    expect(nextVersion("0.0.0", ["minor", "patch"])).toBe("0.1.0");
    expect(nextVersion("1.2.3", ["patch"])).toBe("1.2.4");
    expect(nextVersion("1.2.3", ["minor", "major"])).toBe("2.0.0");
    expect(nextVersion("1.2.3", [])).toBeNull();
    expect(nextVersion("1.2.3", ["none"])).toBeNull();
    // Leaving prerelease mode, as changeset version does.
    expect(nextVersion("0.1.0-next.1", ["minor", "patch"])).toBe("0.1.0");
    expect(nextVersion("0.1.0-next.1", ["patch"])).toBe("0.1.0");
    expect(nextVersion("0.1.0-next.1", ["major"])).toBe("1.0.0");
    expect(nextVersion("1.0.0-next.2", ["major"])).toBe("1.0.0");
    expect(nextVersion("1.2.1-next.0", ["minor"])).toBe("1.3.0");
  });

  it("reads the package's bumps from pending changesets", () => {
    const root = mkdtempSync(join(tmpdir(), "release-test-"));
    mkdirSync(join(root, ".changeset"));
    writeFileSync(join(root, ".changeset/README.md"), "# Changesets\n");
    writeFileSync(join(root, ".changeset/a.md"), '---\n"@avrik-ai/core-platform": minor\n---\n\nA.\n');
    writeFileSync(join(root, ".changeset/b.md"), "---\n'@avrik-ai/core-platform': patch\n---\n\nB.\n");
    writeFileSync(join(root, ".changeset/c.md"), '---\n"other": major\n---\n\nC.\n');
    expect(pendingBumps(root).sort()).toEqual(["minor", "patch"]);
  });

  it("takes the release notes from the changelog's section", () => {
    const changelog = "# @avrik-ai/core-platform\n\n## 0.2.0\n\n### Minor Changes\n\n- Two.\n\n## 0.1.0\n\n- One.\n";
    expect(releaseNotes(changelog, "0.2.0")).toBe("### Minor Changes\n\n- Two.");
    expect(releaseNotes(changelog, "0.1.0")).toBe("- One.");
    expect(releaseNotes(changelog, "9.9.9")).toBe("Release v9.9.9.");
  });

  it("moves the product starter's three pins together", () => {
    const root = mkdtempSync(join(tmpdir(), "release-test-"));
    mkdirSync(join(root, "examples/product/console"), { recursive: true });
    mkdirSync(join(root, "examples/product/backend"), { recursive: true });
    writeFileSync(join(root, "examples/product/.env.example"), "# pin\nCORE_PLATFORM_VERSION=0.0.0\nOTHER=1\n");
    writeFileSync(
      join(root, "examples/product/console/package.json"),
      '{ "dependencies": { "@avrik-ai/core-platform": "0.0.0", "next": "16.0.0" } }\n',
    );
    writeFileSync(
      join(root, "examples/product/backend/go.mod"),
      "module example.com/backend\n\nrequire github.com/avrik-ai/core-platform/go v0.0.0\n",
    );
    expect(pinStarter(root, "0.1.0")).toHaveLength(3);
    expect(readFileSync(join(root, "examples/product/.env.example"), "utf8")).toContain(
      "CORE_PLATFORM_VERSION=0.1.0\nOTHER=1",
    );
    expect(readFileSync(join(root, "examples/product/console/package.json"), "utf8")).toContain(
      '"@avrik-ai/core-platform": "0.1.0", "next": "16.0.0"',
    );
    expect(readFileSync(join(root, "examples/product/backend/go.mod"), "utf8")).toContain(
      "github.com/avrik-ai/core-platform/go v0.1.0",
    );
    expect(pinStarter(root, "0.1.0")).toEqual([]);
  });
});

describe("the Python package (feature 010, task T052)", () => {
  it("refuses when the version is already on PyPI, or on the rehearsal's index", async () => {
    expect(await refusals(PUBLIC, probes({ pythonPublished: async () => true }))).toEqual([
      "avrik-core-platform 0.1.0 is already on PyPI.",
    ]);
    expect(await refusals(REHEARSAL, probes({ pythonPublished: async () => true }))).toEqual([
      "avrik-core-platform 0.1.0 is already on http://127.0.0.1:8090/.",
    ]);
  });

  it("needs no PyPI or GitHub Packages token: the release workflow publishes with Trusted Publishing", async () => {
    const result = await preflight(PUBLIC, probes());
    expect(result.refusals).toEqual([]);
    expect(result.plan?.remote).toContain("python");
    expect(result.plan?.remote).toContain("mirror");
  });

  it("refuses without uv 0.13.0", async () => {
    expect(await refusals(PUBLIC, probes({ uvVersion: () => null }))).toEqual([
      "uv isn't installed; install uv 0.13.0.",
    ]);
    expect(await refusals(PUBLIC, probes({ uvVersion: () => "uv 0.12.9" }))).toEqual([
      'uv 0.13.0 is required, found "uv 0.12.9".',
    ]);
  });

  it("refuses when python/pyproject.toml's version isn't the package's", async () => {
    expect(await refusals(PUBLIC, probes({ pythonPackageVersion: () => "0.0.1" }))).toEqual([
      expect.stringMatching(/pyproject.toml's version is 0.0.1, not 0.0.0/),
    ]);
    expect(
      await refusals(PUBLIC, released({ npmPublished: async () => true, pythonPackageVersion: () => "0.0.0" })),
    ).toEqual([expect.stringMatching(/pyproject.toml's version is 0.0.0, not 0.1.0/)]);
  });

  it("builds every artifact before publishing any", () => {
    const build = STEPS.indexOf("build");
    for (const publish of ["npm", "python", "image", "push", "github"] as const) {
      expect(STEPS.indexOf(publish)).toBeGreaterThan(build);
    }
    expect(STEPS.indexOf("build")).toBeGreaterThan(STEPS.indexOf("version"));
  });

  it("skips publishing the Python package when it's already there, and still builds what's missing", async () => {
    const result = await preflight(PUBLIC, released({ pythonPublished: async () => true }));
    expect(result.refusals).toEqual([]);
    expect(result.plan?.done.python).toBe(true);
    expect(result.plan?.done.build).toBe(false);
  });

  it("parses --python-index for rehearsals only", () => {
    expect(parseArgs(["--rehearsal", "--python-index", "http://127.0.0.1:9999"])).toMatchObject({
      pythonIndex: "http://127.0.0.1:9999/",
    });
    expect(parseArgs([])).toMatchObject({ pythonIndex: "https://upload.pypi.org/legacy/" });
    expect(parseArgs(["--python-index", "http://x"])).toMatchObject({ error: expect.stringMatching(/only apply/) });
  });

  it("publishes the package's very first npm version here, and every later one in the workflow", async () => {
    const first = await preflight(PUBLIC, probes({ npmPackageExists: async () => false }));
    expect(first.plan?.remote).toEqual(["mirror", "python", "github"]);
    expect(first.plan?.done.npm).toBe(false);
    const later = await preflight(PUBLIC, probes());
    expect(later.plan?.remote).toContain("npm");
  });

  it("counts the workflow done once its run for the tag succeeded", async () => {
    const run = { id: 7, status: "completed", conclusion: "success", url: "https://github.com/x/actions/runs/7" };
    const result = await preflight(PUBLIC, released({ remoteTag: () => true, workflowRun: () => run }));
    expect(result.plan?.done.workflow).toBe(true);
    const failed = await preflight(PUBLIC, released({ workflowRun: () => ({ ...run, conclusion: "failure" }) }));
    expect(failed.plan?.done.workflow).toBe(false);
  });

  it("does every step itself in a rehearsal, with no workflow", async () => {
    const result = await preflight(REHEARSAL, probes());
    expect(result.plan?.remote).toEqual([]);
    expect(result.plan?.done.workflow).toBe(true);
  });

  it("has no mirror in a rehearsal unless --mirror-registry names one", async () => {
    const checked = await preflight(REHEARSAL, probes());
    expect(checked.plan?.done.mirror).toBe(true);
    expect(checked.plan?.skipped).toContain("mirror");
    const mirrored = parseArgs(["--rehearsal", "--mirror-registry", "http://127.0.0.1:4874/"]);
    expect("error" in mirrored ? null : mirrored.mirrorRegistry).toBe("http://127.0.0.1:4874");
  });

  it("leaves out what --skip names, and asks for neither its credentials nor its tools", async () => {
    const options = { ...PUBLIC, skip: ["image", "python"] as ReleaseOptions["skip"] };
    const checked = await preflight(
      options,
      probes({
        ghcrLoggedIn: () => false,
        emulation: () => false,
        uvVersion: () => null,
        imageExists: () => {
          throw new Error("must not be checked");
        },
      }),
    );
    expect(checked.refusals).toEqual([]);
    expect(checked.plan?.skipped).toEqual(["image", "python"]);
    expect(checked.plan?.done).toMatchObject({ image: true, python: true });
    expect(checked.plan?.remote).toEqual(["npm", "mirror", "github"]);
  });

  it("parses --skip, and refuses parts it can't skip", () => {
    const parsed = parseArgs(["--skip=image"]);
    expect("error" in parsed ? null : parsed.skip).toEqual(["image"]);
    expect(parseArgs(["--skip", "npm"])).toEqual({ error: "--skip takes image, python, not npm" });
    expect(parseArgs(["--mirror-registry", "http://x"])).toEqual({
      error: "--mirror-registry only apply to --rehearsal",
    });
  });

  it("computes prereleases as changeset version does in prerelease mode", () => {
    const fresh = { tag: "next", released: [] };
    expect(nextPrerelease("0.0.0", fresh, ["minor", "patch"])).toBe("0.1.0-next.0");
    const afterMinor = { tag: "next", released: ["minor", "patch"] as const };
    expect(nextPrerelease("0.1.0-next.0", { ...afterMinor, released: [...afterMinor.released] }, ["patch"])).toBe(
      "0.1.0-next.1",
    );
    expect(nextPrerelease("0.1.0-next.3", { tag: "next", released: ["minor"] }, ["major"])).toBe("1.0.0-next.0");
    expect(nextPrerelease("0.1.1-next.0", { tag: "next", released: ["patch"] }, ["minor"])).toBe("0.2.0-next.0");
    expect(nextPrerelease("0.1.0-next.0", { tag: "next", released: ["minor"] }, [])).toBeNull();
  });

  it("publishes prereleases under their own dist-tag", () => {
    expect(distTag("0.1.0")).toBe("latest");
    expect(distTag("0.1.0-next.0")).toBe("next");
  });
});
