/**
 * Passwords stored before the installation was protected: they sign in until the deadline, take the keyed form at
 * that sign-in, and after the deadline only an email reset helps.
 */
import { hashPassword } from "better-auth/crypto";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { forgetPasswordDeadline, legacyPasswordCount } from "../../../src/server/auth/password-hash.ts";
import { browser, createTestAuth } from "../auth/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const PASSWORD = "an old but long passphrase";

describe("passwords from before protection", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function legacyPerson(email: string) {
    const user = await make.user({ email, email_verified: true });
    await database().query(
      "insert into core_platform.accounts (id, user_id, account_id, provider_id, password) values ($1, $2::uuid, $2::text, 'credential', $3)",
      [newId(), user.id, await hashPassword(PASSWORD)],
    );
    return user;
  }

  const storedPassword = async (userId: unknown) =>
    String(
      (
        await database().query<{ password: string }>(
          "select password from core_platform.accounts where user_id = $1 and provider_id = 'credential'",
          [userId],
        )
      )[0]?.password,
    );

  it("sign in before the deadline, and are then stored in the keyed form", async () => {
    forgetPasswordDeadline();
    const setup = createTestAuth(database());
    const user = await legacyPerson("legacy@example.com");
    const before = await legacyPasswordCount(database().db as never);
    expect(before).toBeGreaterThan(0);
    const signIn = await browser(setup.auth).post("/sign-in/email", {
      email: "legacy@example.com",
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    expect(await storedPassword(user.id)).toMatch(/^cp2\$1\$/);
    expect(await legacyPasswordCount(database().db as never)).toBe(before - 1);
    // And it still signs in, now keyed.
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "legacy@example.com", password: PASSWORD })).status,
    ).toBe(200);
  });

  it("stop signing in after the deadline, looking like a wrong password", async () => {
    const setup = createTestAuth(database());
    await legacyPerson("late@example.com");
    await database().query("update core_platform.trust_meta set password_deadline = now() - interval '1 day'");
    forgetPasswordDeadline();
    try {
      const late = await browser(setup.auth).post("/sign-in/email", { email: "late@example.com", password: PASSWORD });
      const wrong = await browser(setup.auth).post("/sign-in/email", {
        email: "late@example.com",
        password: "not it at all",
      });
      expect(late.status).toBe(wrong.status);
      expect(await late.json()).toEqual(await wrong.json());
    } finally {
      await database().query("update core_platform.trust_meta set password_deadline = now() + interval '90 days'");
      forgetPasswordDeadline();
    }
  });
});
