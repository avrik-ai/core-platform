/** FR-003: length, common passwords, and only a slow salted hash stored. */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth } from "./helpers.ts";

const GOOD = "correct horse battery staple";

describe("passwords", () => {
  const database = migratedDatabase();

  async function signedIn(setup: TestAuth, email: string) {
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email, password: GOOD });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    return person;
  }

  it.each([
    ["under 12 characters", "short pass1", "PASSWORD_TOO_SHORT"],
    ["over 128 characters", "x".repeat(129), "PASSWORD_TOO_LONG"],
    ["common", "1qaz2wsx3edc", "PASSWORD_TOO_COMMON"],
    ["common, in another case", "QWERTY123456", "PASSWORD_TOO_COMMON"],
  ])("refuses a password that's %s on sign-up", async (_case, password, code) => {
    const { auth } = createTestAuth(database());
    const response = await browser(auth).post("/sign-up/email", {
      email: `p${code}${password.length}@example.com`,
      password,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
  });

  it("refuses short and common passwords on reset and change too", async () => {
    const setup = createTestAuth(database());
    const person = await signedIn(setup, "change@example.com");
    const change = await person.post("/change-password", { currentPassword: GOOD, newPassword: "1qaz2wsx3edc" });
    expect(await change.json()).toMatchObject({ code: "PASSWORD_TOO_COMMON" });
    const short = await person.post("/change-password", { currentPassword: GOOD, newPassword: "tiny" });
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });

    await browser(setup.auth).post("/request-password-reset", {
      email: "change@example.com",
      redirectTo: "/reset-password",
    });
    const token = new URL(setup.mail.lastTo("change@example.com")?.links[0] ?? "").pathname.split("/").at(-1);
    const reset = await browser(setup.auth).post("/reset-password", { token, newPassword: "qwerty123456" });
    expect(await reset.json()).toMatchObject({ code: "PASSWORD_TOO_COMMON" });
    // A refused password doesn't use the link up: the same link still resets, once.
    const short2 = await browser(setup.auth).post("/reset-password", { token, newPassword: "tiny" });
    expect(await short2.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    const done = await browser(setup.auth).post("/reset-password", { token, newPassword: `${GOOD}-after-reset` });
    expect(done.status).toBe(200);
    const again = await browser(setup.auth).post("/reset-password", { token, newPassword: `${GOOD}-once-more` });
    expect(await again.json()).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("stores only a keyed scrypt hash", async () => {
    const setup = createTestAuth(database());
    await signedIn(setup, "hash@example.com");
    const [account] = await database().query<{ password: string }>(
      `select a.password from core_platform.accounts a join core_platform.users u on u.id = a.user_id
        where u.email = 'hash@example.com'`,
    );
    expect(account?.password).not.toContain(GOOD);
    // Keyed with the installation key (docs/security.md): its version, then Better Auth's scrypt format, a hex salt
    // and a hex key separated by a colon, over a value only the key can make from the password.
    expect(account?.password).toMatch(/^cp2\$1\$[0-9a-f]{32}:[0-9a-f]{128}$/);
  });
});
