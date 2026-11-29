/** FR-029: each account event writes one audit record of kind "authentication", and failures store no email. */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

type AuditRow = {
  action: string;
  kind: string;
  actor_type: string;
  actor_id: string | null;
  details: Record<string, unknown>;
};

describe("audit records for account events", () => {
  const database = migratedDatabase();
  const records = async (since: number) =>
    database().query<AuditRow & { n: number }>(
      `select action, kind, actor_type, actor_id, details from core_platform.audit_log
        where source = 'auth' order by id offset $1`,
      [since],
    );
  const count = async () =>
    Number(
      (
        await database().query<{ n: string }>("select count(*) as n from core_platform.audit_log where source = 'auth'")
      )[0]?.n,
    );

  it("records sign-up, verification, sign-in, failed sign-in, sign-out, reset, email change and session revocation", async () => {
    const setup = createTestAuth(database());
    const person = browser(setup.auth);
    const start = await count();

    await person.post("/sign-up/email", { email: "audit@example.com", password: PASSWORD });
    await person.get(setup.mail.lastTo("audit@example.com")?.links[0] ?? "");
    await browser(setup.auth).post("/sign-in/email", { email: "audit@example.com", password: "wrong password!!" });
    const second = browser(setup.auth);
    await second.post("/sign-in/email", { email: "audit@example.com", password: PASSWORD });
    await person.post("/revoke-other-sessions");
    await person.post("/change-email", { newEmail: "audit-new@example.com" });
    await person.get(setup.mail.lastTo("audit@example.com")?.links[0] ?? "");
    await person.get(setup.mail.lastTo("audit-new@example.com")?.links[0] ?? "");
    await person.post("/sign-out");
    await browser(setup.auth).post("/request-password-reset", {
      email: "audit-new@example.com",
      redirectTo: "/reset-password",
    });
    const token = new URL(setup.mail.lastTo("audit-new@example.com")?.links[0] ?? "").pathname.split("/").at(-1);
    await browser(setup.auth).post("/reset-password", { token, newPassword: "a brand new passphrase" });

    const rows = await records(start);
    expect(rows.map((row) => row.action)).toEqual([
      "platform:auth:sign-up",
      "platform:auth:email-verified",
      "platform:auth:sign-in",
      "platform:auth:sign-in-failed",
      "platform:auth:sign-in",
      "platform:auth:session-revoked",
      "platform:auth:email-verified",
      "platform:auth:email-changed",
      "platform:auth:sign-out",
      "platform:auth:password-reset",
    ]);
    expect(new Set(rows.map((row) => row.kind))).toEqual(new Set(["authentication"]));
  });

  it("stores an HMAC, never the email, for a failed sign-in with no account", async () => {
    const setup = createTestAuth(database());
    const start = await count();
    await browser(setup.auth).post("/sign-in/email", { email: "ghost@example.com", password: PASSWORD });
    const [row] = await records(start);
    expect(row).toMatchObject({ action: "platform:auth:sign-in-failed", actor_type: "system", actor_id: null });
    expect(JSON.stringify(row)).not.toContain("ghost@example.com");
    expect(row?.details.emailKey).toMatch(/^[0-9a-f]{64}$/);
  });
});
