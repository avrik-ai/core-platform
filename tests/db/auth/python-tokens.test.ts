/**
 * The Python SDK's token exchange and verifier against the console's routes (feature 010, task T021, FR-021a): a
 * service account key is exchanged for a short-lived token that verifies offline and carries the key's id, and once
 * the key is revoked the exchange refuses it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { hasUv, runPython, serve } from "../python.ts";
import { BASE_URL, createTestAuth, type TestAuth } from "./helpers.ts";

describe.skipIf(!hasUv)("the Python SDK's token exchange against the console", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let setup: TestAuth;
  let server: Awaited<ReturnType<typeof serve>>;

  beforeAll(async () => {
    setup = createTestAuth(database());
    server = await serve((request) => setup.auth.apiHandler[request.method as "GET"](request), BASE_URL);
  });
  afterAll(async () => {
    await server?.close();
  });

  it("exchanges a key, verifies the token, and refuses the key once revoked", async () => {
    const org = await make.org();
    const app = await make.app(org.id, { enabled_modules: ["insights"] });
    const serviceAccount = await make.serviceAccount(org.id);
    const { key, id } = await createServiceAccountKey(
      { db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL },
      { serviceAccountId: String(serviceAccount.id), appId: String(app.id), name: "Python e2e" },
    );
    const program = runPython("tokens_e2e", ["--base", server.base, "--issuer", BASE_URL, "--key", key]);
    const verified = await program.next();
    expect(verified).toMatchObject({
      phase: "verified",
      subject: String(serviceAccount.id),
      subject_type: "service_account",
      org: String(org.id),
      app: String(app.id),
      via: "api_key",
      credential_id: id,
      reused: true,
    });
    await database().query("update core_platform.api_keys set revoked_at = now() where id = $1", [id]);
    program.send("revoked");
    expect(await program.next()).toMatchObject({ phase: "refused", status: 401 });
    expect(await program.exited).toBe(0);
  }, 120_000);
});
