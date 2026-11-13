/**
 * The Python SDK's CloudAccess against the console's routes with the simulated AWS provider (feature 010, task T048,
 * FR-022, FR-023): a permitted caller gets credentials and a second request is served from memory, an unpermitted
 * caller gets not found, and a failing account is unavailable. No test calls AWS.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { hasUv, runPython, serve } from "../python.ts";
import { cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

const DEPLOY = "demo:cloudaccount:deploy";

describe.skipIf(!hasUv)("the Python SDK's cloud access against the console", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);
  let server: Awaited<ReturnType<typeof serve>>;

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
    server = await serve((request) => setup.directory.auth.apiHandler[request.method as "GET"](request), BASE_URL);
  });
  afterAll(async () => {
    await server?.close();
  });

  const tokenFor = async (userId: unknown, orgId: unknown) =>
    (
      await createPersonalToken(
        { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
        {
          userId: String(userId),
          orgId: String(orgId),
          name: "Python e2e",
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      )
    ).token;

  it("grants, reuses, refuses and reports a failing account", async () => {
    const { org, ownerAccess, member, sales } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess);
    const editor = await member([{ role: "demo:editor", app: sales.id }]);
    const plain = await member();
    const program = runPython("cloud_e2e", [
      "--base",
      server.base,
      "--token",
      await tokenFor(editor.id, org.id),
      "--other-token",
      await tokenFor(plain.id, org.id),
      "--account",
      summary.id,
      "--app",
      String(sales.id),
      "--action",
      DEPLOY,
    ]);
    expect(await program.next()).toMatchObject({
      phase: "granted",
      account: summary.id,
      has_keys: true,
      reused: true,
      requests: 1,
      secret_in_repr: false,
    });
    expect(await program.next()).toMatchObject({ phase: "refused", answer: "not_found", status: 404 });
    // The console reuses credentials it already issued, so the failing account is one not asked for before.
    const failing = await connectAccount(ownerAccess, { name: "Failing" });
    setup.simulator.setRole(`arn:aws:iam::${failing.account}:role/avrik-access`, { kind: "refused" });
    program.send(`failing ${failing.summary.id}`);
    expect(await program.next()).toMatchObject({ phase: "unavailable", answer: "unavailable", status: 503 });
    expect(await program.exited).toBe(0);
  }, 120_000);
});
