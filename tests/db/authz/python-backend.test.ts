/**
 * A real Python service against a real console (feature 010, task T039), beside go-backend.test.ts: a check and a
 * 100-item filter meet the latency targets with records written (SC-002), an unassignment applies within a minute
 * (SC-008), every decision reaches audit_log once with the credential's name as its source, and a process killed
 * during an outage loses no record (SC-004).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { migratedDatabase } from "../helpers.ts";
import { hasUv, runPython, serve } from "../python.ts";
import { builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe.skipIf(!hasUv)("a Python service against the console", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestAuthz;
  let server: Awaited<ReturnType<typeof serve>>;
  let outage = false;

  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    server = await serve(
      (request) => setup.auth.apiHandler[request.method as "GET"](request),
      "http://localhost:3100",
      (request) =>
        outage && new URL(request.url).pathname.endsWith("/authz/decisions")
          ? Response.json({ error: "unavailable", message: "Simulated outage." }, { status: 503 })
          : undefined,
    );
  });
  afterAll(async () => {
    await server?.close();
  });

  const count = async (org: unknown) => {
    const [row] = await database().query<{ n: number; sources: string[] | null; ids: number }>(
      "select count(*)::int as n, array_agg(distinct source) as sources, count(distinct id)::int as ids from core_platform.audit_log where org_id = $1 and kind = 'authorization'",
      [org],
    );
    return row;
  };

  it("meets the targets, applies a change within a minute and records every decision once", async () => {
    const { org, user, appA } = await world();
    const assignment = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const { key } = await createBackendCredential(database().db as never, { name: "Python e2e" });
    const program = runPython("authorizer_e2e", [
      "--base",
      server.base,
      "--credential",
      key,
      "--org",
      String(org.id),
      "--user",
      String(user.id),
      "--app",
      String(appA.id),
      "--refresh",
      "1",
      "--measure",
      "200",
      "--spool",
      mkdtempSync(join(tmpdir(), "cp-py-spool-")),
    ]);
    const measured = await program.next();
    expect(measured).toMatchObject({ phase: "measured", allowed: true });
    expect(measured.p95ms as number).toBeLessThan(10);
    expect(measured.batchP95ms as number).toBeLessThan(50);
    await database().query("delete from core_platform.role_assignments where id = $1", [assignment.id]);
    program.send("changed");
    const changed = await program.next();
    expect(changed).toMatchObject({ phase: "changed", denied: true });
    expect(changed.seconds as number).toBeLessThan(60);
    const closed = await program.next();
    expect(closed).toMatchObject({ phase: "closed" });
    const stored = await count(org.id);
    expect(stored?.sources).toEqual(["Python e2e"]);
    expect(stored?.n).toBe(closed.records);
    console.log(
      `Python check p95 ${measured.p95ms} ms, batch of 100 ${measured.batchP95ms} ms; change applied in ${(changed.seconds as number).toFixed(1)} s`,
    );
  }, 180_000);

  it("loses no record when the process is killed during an outage (SC-004)", async () => {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const { key } = await createBackendCredential(database().db as never, { name: "Python outage" });
    const spool = mkdtempSync(join(tmpdir(), "cp-py-spool-"));
    const common = ["--base", server.base, "--credential", key, "--org", String(org.id)];
    const ids = ["--user", String(user.id), "--app", String(appA.id), "--spool", spool];
    outage = true;
    try {
      const first = runPython("authorizer_e2e", ["--mode", "outage", "--checks", "40", ...common, ...ids]);
      const spooled = await first.next();
      expect(spooled).toMatchObject({ phase: "spooled", decisions: 40, allowed: true });
      first.child.kill("SIGKILL");
      await first.exited;
      expect((await count(org.id))?.n).toBe(0);
    } finally {
      outage = false;
    }
    const second = runPython("authorizer_e2e", ["--mode", "deliver", ...common, ...ids]);
    const delivered = await second.next();
    expect(delivered).toMatchObject({ phase: "delivered", leftovers: 0 });
    const stored = await count(org.id);
    expect(stored?.n).toBe(40 + (delivered.decisions as number));
    expect(stored?.ids).toBe(stored?.n);
  }, 180_000);
});
