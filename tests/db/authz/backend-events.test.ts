/**
 * Go and Python backends recording module events against a real console (feature 011, US2, SC-004), through the
 * e2e programs in go/authz/internal/e2e and python/tests/e2e/events_e2e.py: events for a caller and on the backend's
 * own reach audit_log once each, also when the console is unreachable while they're recorded; refusals happen before
 * anything is spooled; an event the console refuses is set aside; and a full spool refuses.
 *
 * The outage here is short. Events wait in the spool for as long as the console is down, up to the 24 hours the
 * console accepts, so a longer outage behaves the same way.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { ledgerModule } from "../../authz/event-scenarios.ts";
import { migratedDatabase } from "../helpers.ts";
import { hasGo, hasUv, type PythonProgram, runGo, runPython, serve } from "../python.ts";
import { createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Language = { name: string; available: boolean; run(args: string[]): PythonProgram };

const LANGUAGES: Language[] = [
  { name: "Go", available: hasGo, run: (args) => runGo(["--event", ...args]) },
  { name: "Python", available: hasUv, run: (args) => runPython("events_e2e", args) },
];

for (const language of LANGUAGES) {
  describe.skipIf(!language.available)(`a ${language.name} backend recording module events`, () => {
    const database = migratedDatabase();
    const { world } = worlds(database);
    let setup: TestAuthz;
    let server: Awaited<ReturnType<typeof serve>>;
    let outage = false;
    let scenes = 0;

    beforeAll(async () => {
      setup = createTestAuthz(database(), { modules: [demoModule, ledgerModule] });
      await setup.authz.syncBuiltIns();
      server = await serve(
        (request) => setup.auth.apiHandler[request.method as "GET"](request),
        "http://localhost:3100",
        (request) =>
          outage && new URL(request.url).pathname.endsWith("/authz/events")
            ? Response.json({ error: "unavailable", message: "Simulated outage." }, { status: 503 })
            : undefined,
      );
    }, 120_000);
    afterAll(async () => {
      await server?.close();
    });

    async function scene() {
      const { org, user, appA, appB } = await world();
      await database().query("update core_platform.apps set enabled_modules = $1 where id = $2", [
        JSON.stringify(["demo", "ledger"]),
        appA.id,
      ]);
      const name = `${language.name} ledger ${++scenes}`;
      const { key } = await createBackendCredential(database().db as never, { name });
      const spool = mkdtempSync(join(tmpdir(), "events-e2e-"));
      const start = (extra: string[] = []) =>
        language.run([
          "--base",
          server.base,
          "--credential",
          key,
          "--spool",
          spool,
          "--org",
          String(org.id),
          "--stdin",
          ...extra,
        ]);
      const entry = (app: unknown) => ({ type: "ledger::Entry", id: "e-1", app: String(app) });
      const rows = async () =>
        (await database().query(
          "select * from core_platform.audit_log where org_id = $1 and kind = 'module_event' order by id",
          [org.id],
        )) as Record<string, unknown>[];
      return { org, user, appA, appB, key, name, spool, start, entry, rows };
    }

    /** Sends one event and returns the program's answer for it. */
    const record = async (program: PythonProgram, event: Record<string, unknown>, org?: unknown) => {
      program.send(JSON.stringify(org ? { org: String(org), ...event } : event));
      const answer = await program.next();
      if (process.env.DEBUG_EVENTS) console.log(language.name, JSON.stringify(event).slice(0, 80), answer);
      return answer;
    };
    const close = async (program: PythonProgram) => {
      program.child.stdin.end();
      const closed = await program.next();
      await program.exited;
      return closed;
    };

    it("records a caller's events once each, also during an outage, and refuses bad ones before spooling", async () => {
      const s = await scene();
      const program = s.start(["--user", String(s.user.id)]);
      const first = await record(program, {
        action: "ledger:entry:export",
        resource: s.entry(s.appA.id),
        details: { rows: 1 },
      });
      expect(first.phase).toBe("recorded");
      expect(await record(program, { action: "ledger:entry:delete", resource: s.entry(s.appA.id) })).toEqual({
        phase: "refused",
        reason: "ledger:entry:delete isn't a declared event",
      });
      expect(await record(program, { action: "ledger:entry:export", resource: s.entry(s.appB.id) })).toEqual({
        phase: "refused",
        reason: "the module is off in the App",
      });
      outage = true;
      const during = [
        await record(program, { action: "ledger:entry:export", resource: s.entry(s.appA.id), details: { rows: 2 } }),
        await record(program, { action: "ledger:sync:run", app: String(s.appA.id) }),
      ];
      expect(during.map((answer) => answer.phase)).toEqual(["recorded", "recorded"]);
      outage = false;
      const closed = await close(program);
      expect(closed.phase).toBe("closed");
      const ids = [first.id, ...during.map((answer) => answer.id)];
      expect(closed.ids).toEqual(ids);
      const recorded = await s.rows();
      expect(recorded.map((row) => row.id)).toEqual(ids);
      for (const row of recorded) {
        expect(row).toMatchObject({
          actor_type: "user",
          actor_id: s.user.id,
          actor_label: s.user.email,
          source: s.name,
          module: "ledger",
          app_id: s.appA.id,
        });
      }
      expect(recorded[1]?.details).toEqual({ rows: 2 });
    }, 180_000);

    it("records the backend's own events as `system`, and sets aside one the console refuses", async () => {
      const s = await scene();
      const program = s.start();
      const own = await record(program, { action: "ledger:sync:run" }, s.org.id);
      expect(own.phase).toBe("recorded");
      // The sender runs every 2 seconds: let this one reach the console before the outage.
      for (let tries = 0; tries < 50 && (await s.rows()).length === 0; tries++)
        await new Promise((resolve) => setTimeout(resolve, 200));
      outage = true;
      const doomed = await record(program, { action: "ledger:sync:run", details: { last: true } }, s.org.id);
      expect(doomed.phase).toBe("recorded");
      // The org is scheduled for deletion while the event waits, so the console refuses it on delivery.
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await database().query("update core_platform.orgs set removed_at = now() where id = $1", [s.org.id]);
      outage = false;
      await close(program);
      const recorded = await s.rows();
      expect(recorded.map((row) => row.id)).toEqual([own.id]);
      expect(recorded[0]).toMatchObject({ actor_type: "system", actor_id: null, actor_label: s.name });
      const rejected = readdirSync(s.spool).filter((name) => name.endsWith(".rejected"));
      expect(rejected).toHaveLength(1);
      expect(readFileSync(join(s.spool, rejected[0] as string), "utf8")).toContain(String(doomed.id));
    }, 180_000);

    it("refuses events once the spool is full", async () => {
      const s = await scene();
      outage = true;
      const program = s.start(["--user", String(s.user.id), "--spool-max", "900"]);
      const answers: Record<string, unknown>[] = [];
      for (let index = 0; index < 6; index++)
        answers.push(await record(program, { action: "ledger:entry:export", resource: s.entry(s.appA.id) }));
      outage = false;
      await close(program);
      expect(answers[0]?.phase).toBe("recorded");
      const refused = answers.filter((answer) => answer.phase === "refused");
      expect(refused.length).toBeGreaterThan(0);
      expect(String(refused[0]?.reason)).toMatch(/spool is full/);
    }, 180_000);
  });
}
