/**
 * Drives the Python SDK's e2e programs (python/tests/e2e) against the console's routes, as go-backend.test.ts drives
 * the Go module (feature 010, research R17). The tests skip when uv isn't installed; `pnpm ci:local`'s preflight
 * requires it, so CI never skips them.
 */
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";

export const PYTHON_DIR = fileURLToPath(new URL("../../python", import.meta.url));

export const hasUv = (() => {
  try {
    execFileSync("uv", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

type Handler = (request: Request) => Promise<Response> | Response;

/**
 * Serves `handler` on a local port. Requests reach it as if sent to `asOrigin`, the base URL the console issues
 * tokens for. `intercept` may answer first, for example to simulate an outage.
 */
export async function serve(
  handler: Handler,
  asOrigin: string,
  intercept?: (request: Request) => Response | undefined,
): Promise<{ base: string; close(): Promise<void> }> {
  const server: Server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const request = new Request(`${asOrigin}${incoming.url}`, {
      method: incoming.method ?? "GET",
      headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value] as [string, string]] : [],
      ),
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    });
    const response = intercept?.(request) ?? (await handler(request));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    base: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export type PythonProgram = {
  child: ChildProcessWithoutNullStreams;
  /** The next JSON line the program prints. */
  next(): Promise<Record<string, unknown>>;
  send(line: string): void;
  exited: Promise<number | null>;
};

let synced = false;

/**
 * Runs python/tests/e2e/<name>.py in the package's environment. The environment's interpreter runs the program
 * itself, not `uv run`, so a signal sent to the child reaches Python (a SIGKILL can't be forwarded).
 */
export function runPython(name: string, args: string[], env: Record<string, string> = {}): PythonProgram {
  if (!synced) {
    execFileSync("uv", ["sync", "--locked", "--quiet"], { cwd: PYTHON_DIR, stdio: "inherit" });
    synced = true;
  }
  const child = spawn(join(PYTHON_DIR, ".venv/bin/python"), [`tests/e2e/${name}.py`, ...args], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: "1", ...env },
  });
  return programOf(child);
}

export const GO_DIR = fileURLToPath(new URL("../../go", import.meta.url));

export const hasGo = (() => {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** Runs go/authz/internal/e2e with `args`, read the same way as the Python programs (feature 011). */
export function runGo(args: string[]): PythonProgram {
  return programOf(spawn("go", ["run", "./authz/internal/e2e", ...args], { cwd: GO_DIR, env: process.env }));
}

/** A child process that prints one JSON object per line. */
function programOf(child: ChildProcessWithoutNullStreams): PythonProgram {
  const lines: Interface = createInterface({ input: child.stdout });
  const queue: Record<string, unknown>[] = [];
  const waiting: ((value: Record<string, unknown>) => void)[] = [];
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  lines.on("line", (line) => {
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // not one of the program's lines
    }
    const resolve = waiting.shift();
    if (resolve) resolve(value);
    else queue.push(value);
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  void exited.then(() => {
    for (const resolve of waiting.splice(0)) resolve({ phase: "exited", stderr: stderr.slice(-4000) });
  });
  return {
    child,
    next: () =>
      new Promise((resolve) => {
        const value = queue.shift();
        if (value) resolve(value);
        else waiting.push(resolve);
      }),
    send: (line) => child.stdin.write(`${line}\n`),
    exited,
  };
}
