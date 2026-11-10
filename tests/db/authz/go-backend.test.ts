/**
 * A real Go service against a real console (004 task T060, US6 scenarios 3 and 5, SC-004, SC-007): an unassignment
 * applies within a minute, every decision reaches audit_log with the credential's name, and a check, spool write
 * included, adds under 10 ms at the 95th percentile.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const GO_DIR = fileURLToPath(new URL("../../../go", import.meta.url));
const hasGo = (() => {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGo)("a Go service against the console", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestAuthz;
  let server: Server;
  let base = "";

  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    server = createServer(async (incoming, outgoing) => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const request = new Request(`http://localhost:3100${incoming.url}`, {
        method: incoming.method ?? "GET",
        headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
          typeof value === "string" ? [[name, value] as [string, string]] : [],
        ),
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = await setup.auth.apiHandler[(incoming.method ?? "GET") as "GET"](request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
  });

  it("applies an unassignment within a minute and records every decision", async () => {
    const { org, user, appA } = await world();
    const assignment = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const { key } = await createBackendCredential(database().db as never, { name: "Go e2e" });
    const child: ChildProcessWithoutNullStreams = spawn(
      "go",
      [
        "run",
        "./authz/internal/e2e",
        "-base",
        base,
        "-credential",
        key,
        "-org",
        String(org.id),
        "-user",
        String(user.id),
        "-app",
        String(appA.id),
        "-refresh",
        "1s",
        "-measure",
        "200",
        "-spool",
        mkdtempSync(join(tmpdir(), "cp-spool-")),
      ],
      { cwd: GO_DIR },
    );
    const lines = createInterface({ input: child.stdout });
    const events: Record<string, unknown>[] = [];
    const next = () =>
      new Promise<Record<string, unknown>>((resolve) => lines.once("line", (line) => resolve(JSON.parse(line))));
    const measured = await next();
    events.push(measured);
    expect(measured).toMatchObject({ phase: "measured", allowed: true });
    expect(measured.p95ms as number).toBeLessThan(10);
    await database().query("delete from core_platform.role_assignments where id = $1", [assignment.id]);
    child.stdin.write("changed\n");
    const changed = await next();
    expect(changed).toMatchObject({ phase: "changed", denied: true });
    expect(changed.seconds as number).toBeLessThan(60);
    expect(await next()).toMatchObject({ phase: "closed" });
    const [count] = await database().query<{ n: number; sources: string[] }>(
      "select count(*)::int as n, array_agg(distinct source) as sources from core_platform.audit_log where org_id = $1 and kind = 'authorization'",
      [org.id],
    );
    expect(count?.sources).toEqual(["Go e2e"]);
    expect(count?.n).toBeGreaterThan(200);
    console.log(`Go check p95 ${measured.p95ms} ms; change applied in ${(changed.seconds as number).toFixed(1)} s`);
  }, 180_000);
});
