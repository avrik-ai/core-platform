/**
 * A temporary local npm registry (Verdaccio) for tests that publish the package: the consumer test
 * (scripts/test-consumer.ts) and the release rehearsal in `pnpm ci:local --only=release` (feature 008, research R17).
 * It serves only `@avrik-ai` packages published during the test; everything else installs from the public registry.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

export async function waitFor(url: string, timeoutMs = 60_000) {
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

export class Registry {
  /** `http://127.0.0.1:<port>`, with no trailing slash. */
  url = "";
  /** `127.0.0.1:<port>`, as .npmrc auth lines name it. */
  host = "";
  /** A token for a throwaway user, allowed to publish. */
  token = "";
  /** An .npmrc with the scope's registry and the token. */
  npmrc = "";
  private process: ChildProcess | undefined;

  async start(work: string) {
    const port = await freePort();
    const dir = join(work, "registry");
    mkdirSync(dir, { recursive: true });
    const configPath = join(dir, "verdaccio.yaml");
    cpSync(join(root, "tests/consumer/verdaccio.yaml"), configPath);
    // An explicit address, because `localhost` resolves to IPv4 or IPv6 first depending on the machine.
    this.host = `127.0.0.1:${port}`;
    this.url = `http://${this.host}`;
    this.process = spawn(join(root, "node_modules/.bin/verdaccio"), ["--config", configPath, "--listen", this.host], {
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
    this.token = ((await response.json()) as { token: string }).token;
    this.npmrc = join(dir, ".npmrc");
    writeFileSync(this.npmrc, `@avrik-ai:registry=${this.url}/\n//${this.host}/:_authToken=${this.token}\n`);
    console.log(`\nLocal registry at ${this.url}`);
  }

  publish(tarball: string) {
    const args = ["publish", tarball, "--registry", this.url, "--userconfig", this.npmrc, "--access", "public"];
    console.log(`\n$ npm ${args.join(" ")}`);
    const result = spawnSync("npm", args, { cwd: root, stdio: "inherit" });
    if (result.status !== 0) throw new Error(`npm publish failed with exit code ${result.status}`);
  }

  /** The versions of a package this registry has. */
  async versions(name: string): Promise<string[]> {
    const url = `${this.url}/${name.replace("/", "%2f")}`;
    // Once more on a dropped connection: Verdaccio closes idle keep-alive sockets that fetch may reuse.
    const response = await fetch(url).catch(() => fetch(url));
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`The registry answered ${response.status} for ${name}`);
    return Object.keys(((await response.json()) as { versions?: Record<string, unknown> }).versions ?? {});
  }

  /** Points an app's `@avrik-ai` scope at this registry. Installing needs no token. */
  writeNpmrc(directory: string) {
    writeFileSync(join(directory, ".npmrc"), `@avrik-ai:registry=${this.url}/\n`);
  }

  stop() {
    this.process?.kill();
  }
}
