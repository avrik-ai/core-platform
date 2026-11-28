/** FR-008, SC-009: limits per source and per account. */
import { afterEach, describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth, withClock } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("limits", () => {
  const database = migratedDatabase();
  let clock: ReturnType<typeof withClock> | undefined;
  afterEach(() => {
    clock?.restore();
    clock = undefined;
  });

  async function verified(setup: TestAuth, email: string) {
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email, password: PASSWORD });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
  }

  it("answers repeated requests from one source with 429", async () => {
    const setup = createTestAuth(database());
    const source = browser(setup.auth);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      statuses.push(
        (await source.post("/sign-in/email", { email: "any@example.com", password: "wrong password!!" })).status,
      );
    }
    expect(statuses).toContain(429);
    // Another source isn't affected.
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "any@example.com", password: "wrong password!!" }))
        .status,
    ).toBe(401);
  });

  it("locks an account for 15 minutes after 10 failed sign-ins within 10 minutes, from any source (SC-009)", async () => {
    const setup = createTestAuth(database());
    await verified(setup, "target@example.com");
    await verified(setup, "bystander@example.com");
    clock = withClock();
    for (let attempt = 0; attempt < 10; attempt++) {
      // A new source each time, so only the per-account limit applies.
      const response = await browser(setup.auth).post("/sign-in/email", {
        email: "target@example.com",
        password: "wrong password!!",
      });
      expect(response.status).toBe(401);
      clock.advance(30_000);
    }
    const locked = await browser(setup.auth).post("/sign-in/email", {
      email: "target@example.com",
      password: PASSWORD,
    });
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ code: "TOO_MANY_ATTEMPTS" });
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);

    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "bystander@example.com", password: PASSWORD })).status,
    ).toBe(200);

    clock.advance(15 * 60 * 1000 + 1000);
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "target@example.com", password: PASSWORD })).status,
    ).toBe(200);
  });

  it("lets the owner back in at once after they reset the password", async () => {
    const setup = createTestAuth(database());
    await verified(setup, "locked@example.com");
    clock = withClock();
    for (let attempt = 0; attempt < 10; attempt++) {
      await browser(setup.auth).post("/sign-in/email", { email: "locked@example.com", password: "wrong password!!" });
      clock.advance(30_000);
    }
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "locked@example.com", password: PASSWORD })).status,
    ).toBe(429);
    await browser(setup.auth).post("/request-password-reset", {
      email: "locked@example.com",
      redirectTo: "/reset-password",
    });
    const token = new URL(setup.mail.lastTo("locked@example.com")?.links[0] ?? "").pathname.split("/").at(-1);
    const renewed = "a new passphrase for the owner";
    expect((await browser(setup.auth).post("/reset-password", { token, newPassword: renewed })).status).toBe(200);
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "locked@example.com", password: renewed })).status,
    ).toBe(200);
  });

  it("holds the account limit against attempts sent in parallel (code review P1 #9)", async () => {
    const setup = createTestAuth(database());
    await verified(setup, "parallel@example.com");
    const statuses = await Promise.all(
      Array.from(
        { length: 16 },
        async () =>
          (
            await browser(setup.auth).post("/sign-in/email", {
              email: "parallel@example.com",
              password: "wrong password!!",
            })
          ).status,
      ),
    );
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(10);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(6);
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "parallel@example.com", password: PASSWORD })).status,
    ).toBe(429);
  });

  it("doesn't count an attempt that ends some other way than a wrong password", async () => {
    const setup = createTestAuth(database());
    await verified(setup, "counted@example.com");
    for (let attempt = 0; attempt < 9; attempt++) {
      await browser(setup.auth).post("/sign-in/email", { email: "counted@example.com", password: "wrong password!!" });
    }
    // Refused before the password is checked: the body is invalid. It gives its count back.
    await browser(setup.auth).post("/sign-in/email", { email: "counted@example.com", password: 12 });
    expect(
      (await browser(setup.auth).post("/sign-in/email", { email: "counted@example.com", password: PASSWORD })).status,
    ).toBe(200);
  });

  it("counts failures only within 10 minutes", async () => {
    const setup = createTestAuth(database());
    await verified(setup, "slow@example.com");
    clock = withClock();
    for (let attempt = 0; attempt < 12; attempt++) {
      const response = await browser(setup.auth).post("/sign-in/email", {
        email: "slow@example.com",
        password: "wrong password!!",
      });
      expect(response.status).toBe(401);
      clock.advance(2 * 60 * 1000);
    }
  });

  it("keeps no email addresses in the failure table", async () => {
    const setup = createTestAuth(database());
    await browser(setup.auth).post("/sign-in/email", { email: "private@example.com", password: "wrong password!!" });
    const rows = await database().query<{ account_key: string }>(
      "select account_key from core_platform.sign_in_failures",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.account_key).not.toContain("@");
  });
});
