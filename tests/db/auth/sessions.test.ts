/** FR-006, FR-032, SC-010: session limits, people's own sessions, cookies and cross-site requests. */
import { afterEach, describe, expect, it } from "vitest";

import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth, withClock } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe("sessions", () => {
  const database = migratedDatabase();
  let clock: ReturnType<typeof withClock> | undefined;
  afterEach(() => {
    clock?.restore();
    clock = undefined;
  });

  async function signedIn(setup: TestAuth, email: string) {
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email, password: PASSWORD });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    return person;
  }

  describe("lifetime (SC-010)", () => {
    it("is still active at 7h44m idle, and has ended at 8 hours idle", async () => {
      const setup = createTestAuth(database());
      clock = withClock();
      const person = await signedIn(setup, "idle@example.com");
      clock.advance(7 * HOUR + 44 * MINUTE);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).not.toBeNull();

      const other = await signedIn(setup, "idle2@example.com");
      clock.advance(8 * HOUR);
      expect(await resolveSessionIdentity(setup.auth, other.headers())).toBeNull();
    });

    // Better Auth gives `rememberMe: false` a fixed session that never slides, which the idle limit can't measure.
    it("ignores rememberMe, so a session without it times out for inactivity like any other", async () => {
      const setup = createTestAuth(database(), { session: { maxHours: 12 } });
      clock = withClock();
      await signedIn(setup, "remember@example.com");
      const person = browser(setup.auth);
      const response = await person.post("/sign-in/email", {
        email: "remember@example.com",
        password: PASSWORD,
        rememberMe: false,
      });
      expect(response.status).toBe(200);
      clock.advance(7 * HOUR + 44 * MINUTE);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).not.toBeNull();
      const idle = browser(setup.auth);
      await idle.post("/sign-in/email", { email: "remember@example.com", password: PASSWORD, rememberMe: false });
      clock.advance(8 * HOUR);
      expect(await resolveSessionIdentity(setup.auth, idle.headers())).toBeNull();
    });

    it("ends 24 hours after sign-in, even when active", async () => {
      const setup = createTestAuth(database());
      clock = withClock();
      const person = await signedIn(setup, "busy@example.com");
      for (let elapsed = 0; elapsed < 23 * HOUR; elapsed += HOUR) {
        clock.advance(HOUR);
        expect(await resolveSessionIdentity(setup.auth, person.headers())).not.toBeNull();
      }
      clock.advance(HOUR);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
      expect(
        await database().query(
          "select 1 from core_platform.sessions s join core_platform.users u on u.id = s.user_id where u.email = 'busy@example.com'",
        ),
      ).toEqual([]);
    });

    it("applies to Better Auth's own endpoints too", async () => {
      const setup = createTestAuth(database());
      clock = withClock();
      const person = await signedIn(setup, "endpoint@example.com");
      clock.advance(9 * HOUR);
      const response = await person.get("/list-sessions");
      expect(response.status).toBe(401);
    });
  });

  describe("people's own sessions", () => {
    it("can be listed and revoked by their owner", async () => {
      const setup = createTestAuth(database());
      const laptop = await signedIn(setup, "owner@example.com");
      const phone = browser(setup.auth);
      await phone.post("/sign-in/email", { email: "owner@example.com", password: PASSWORD });
      const listed = (await (await laptop.get("/list-sessions")).json()) as { token: string }[];
      expect(listed).toHaveLength(2);
      const phoneToken = listed.find((session) =>
        phone.cookies.get("core-platform.session_token")?.startsWith(session.token),
      );
      expect(phoneToken).toBeDefined();
      expect((await laptop.post("/revoke-session", { token: phoneToken?.token })).status).toBe(200);
      expect(await resolveSessionIdentity(setup.auth, phone.headers())).toBeNull();
      expect(await resolveSessionIdentity(setup.auth, laptop.headers())).not.toBeNull();
    });

    it("lists only the caller's sessions, and refuses to revoke someone else's like a missing one (Principle IX)", async () => {
      const setup = createTestAuth(database());
      const alice = await signedIn(setup, "alice@example.com");
      const bob = await signedIn(setup, "bob@example.com");
      const aliceSessions = (await (await alice.get("/list-sessions")).json()) as { token: string; userId: string }[];
      expect(aliceSessions).toHaveLength(1);
      const bobSessions = (await (await bob.get("/list-sessions")).json()) as { token: string }[];
      const bobToken = bobSessions[0]?.token;

      const otherResponse = await alice.post("/revoke-session", { token: bobToken });
      const missingResponse = await alice.post("/revoke-session", { token: "no-such-session-token" });
      expect(otherResponse.status).toBe(missingResponse.status);
      expect(await otherResponse.json()).toEqual(await missingResponse.json());
      expect(await resolveSessionIdentity(setup.auth, bob.headers())).not.toBeNull();
    });
  });

  describe("cookies (FR-032)", () => {
    it("are HTTP-only and SameSite=Lax, and not Secure on localhost", async () => {
      const setup = createTestAuth(database());
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "cookie@example.com", password: PASSWORD });
      const response = await person.get(setup.mail.lastTo("cookie@example.com")?.links[0] ?? "");
      const cookie = response.headers.getSetCookie().find((value) => value.startsWith("core-platform.session_token="));
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).not.toMatch(/Secure/i);
    });

    it("are Secure for an https base URL", async () => {
      const setup = createTestAuth(database(), { baseURL: "https://console.example.com" });
      const person = browser(setup.auth, { origin: "https://console.example.com" });
      await person.post("https://console.example.com/api/auth/sign-up/email", {
        email: "secure@example.com",
        password: PASSWORD,
      });
      const link = setup.mail.lastTo("secure@example.com")?.links[0] ?? "";
      const response = await person.get(link);
      const cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="));
      expect(cookie).toMatch(/^__Secure-core-platform\.session_token=/);
      expect(cookie).toMatch(/Secure/i);
    });
  });

  it("refuses a sign-in from an untrusted origin (FR-032)", async () => {
    const setup = createTestAuth(database());
    await signedIn(setup, "csrf@example.com");
    const response = await browser(setup.auth, { origin: "https://attacker.example" }).post("/sign-in/email", {
      email: "csrf@example.com",
      password: PASSWORD,
    });
    expect(response.status).toBe(403);
    expect(BASE_URL).toBe("http://localhost:3100");
  });
});
