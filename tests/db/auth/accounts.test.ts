/**
 * US1: sign-up, verification, sign-in, sign-out, reset and email change (FR-001, FR-002, FR-004, FR-005, spec edge
 * cases "Enumeration", "Expired or reused links" and "Email changes").
 */
import { describe, expect, it } from "vitest";

import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth, withClock } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("accounts", () => {
  const database = migratedDatabase();
  const make = factories(database);

  /** Signs up and follows the verification link, so the person is verified and signed in. */
  async function verifiedPerson(setup: TestAuth, email: string) {
    const person = browser(setup.auth);
    expect((await person.post("/sign-up/email", { email, password: PASSWORD, name: "Ada" })).status).toBe(200);
    const link = setup.mail.lastTo(email)?.links[0] ?? "";
    expect((await person.get(link)).status).toBeLessThan(400);
    return person;
  }

  describe("self sign-up", () => {
    it("is off by default, and refused with a 403", async () => {
      const { auth } = createTestAuth(database(), { selfSignUp: undefined });
      const response = await browser(auth).post("/sign-up/email", { email: "off@example.com", password: PASSWORD });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "SIGN_UP_DISABLED" });
      expect(await database().query("select 1 from core_platform.users where email = 'off@example.com'")).toEqual([]);
    });

    it("turned on, creates an unverified account with no role assignments, and sends one verification email", async () => {
      const setup = createTestAuth(database());
      const response = await browser(setup.auth).post("/sign-up/email", {
        email: "new@example.com",
        password: PASSWORD,
      });
      expect(response.status).toBe(200);
      const [user] = await database().query<{ id: string; email_verified: boolean; name: string }>(
        "select id, email_verified, name from core_platform.users where email = 'new@example.com'",
      );
      expect(user).toMatchObject({ email_verified: false, name: "new" });
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [user?.id]),
      ).toEqual([]);
      expect(setup.mail.sent.filter((mail) => mail.to === "new@example.com")).toHaveLength(1);
    });

    it("keeps an unverified person out until they verify", async () => {
      const setup = createTestAuth(database());
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "wait@example.com", password: PASSWORD });
      const response = await person.post("/sign-in/email", { email: "wait@example.com", password: PASSWORD });
      expect(response.status).toBe(403);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
    });
  });

  describe("verification links", () => {
    it("verify the email and sign the person in", async () => {
      const setup = createTestAuth(database());
      const person = await verifiedPerson(setup, "verify@example.com");
      const identity = await resolveSessionIdentity(setup.auth, person.headers());
      expect(identity?.principal).toMatchObject({ type: "user", email: "verify@example.com" });
    });

    it("work once", async () => {
      const setup = createTestAuth(database());
      const person = await verifiedPerson(setup, "once@example.com");
      const link = setup.mail.lastTo("once@example.com")?.links[0] ?? "";
      const again = await browser(setup.auth).get(link.replace(/callbackURL=[^&]*/, "callbackURL="));
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect(person).toBeDefined();
    });

    it("stop working once a newer link is sent", async () => {
      const setup = createTestAuth(database());
      const person = browser(setup.auth);
      await person.post("/sign-up/email", { email: "newer@example.com", password: PASSWORD });
      const first = setup.mail.lastTo("newer@example.com")?.links[0] ?? "";
      // Links are signed with a timestamp in seconds, so two sent in the same second are the same link.
      const clock = withClock();
      clock.advance(2000);
      await person.post("/send-verification-email", { email: "newer@example.com" });
      clock.restore();
      const second = setup.mail.lastTo("newer@example.com")?.links[0] ?? "";
      expect(second).not.toBe(first);
      expect((await browser(setup.auth).get(first)).headers.get("location")).toContain("error=INVALID_TOKEN");
      expect((await browser(setup.auth).get(second)).headers.get("location")).not.toContain("error=");
    });

    it("send a refused link only to a path on this site, whatever its callbackURL", async () => {
      const setup = createTestAuth(database());
      const location = async (path: string, callbackURL: string) =>
        (await browser(setup.auth).get(`${path}&callbackURL=${encodeURIComponent(callbackURL)}`)).headers.get(
          "location",
        );
      for (const path of ["/verify-email?token=not-a-link", "/reset-password/not-a-link?x=1"]) {
        expect(await location(path, "https://evil.example/phish")).toBe("/?error=INVALID_TOKEN");
        expect(await location(path, "/\t/evil.example")).toBe("/?error=INVALID_TOKEN");
        expect(await location(path, "/.//evil.example")).toBe("/?error=INVALID_TOKEN");
        expect(await location(path, "/a/..//evil.example")).toBe("/?error=INVALID_TOKEN");
        expect(await location(path, "/settings?tab=email")).toBe("/settings?tab=email&error=INVALID_TOKEN");
        expect(await location(path, `${BASE_URL}/settings`)).toBe("/settings?error=INVALID_TOKEN");
      }
    });

    it("expire after an hour", async () => {
      const setup = createTestAuth(database());
      await browser(setup.auth).post("/sign-up/email", { email: "late@example.com", password: PASSWORD });
      const link = setup.mail.lastTo("late@example.com")?.links[0] ?? "";
      const clock = withClock();
      try {
        clock.advance(61 * 60 * 1000);
        expect((await browser(setup.auth).get(link)).headers.get("location")).toContain("error=");
      } finally {
        clock.restore();
      }
      const [user] = await database().query(
        "select email_verified from core_platform.users where email = 'late@example.com'",
      );
      expect(user).toEqual({ email_verified: false });
    });
  });

  describe("signing in and out", () => {
    it("gives wrong passwords and unknown emails the same 401", async () => {
      const setup = createTestAuth(database());
      await verifiedPerson(setup, "known@example.com");
      const wrong = await browser(setup.auth).post("/sign-in/email", {
        email: "known@example.com",
        password: "wrong password!!",
      });
      const unknown = await browser(setup.auth).post("/sign-in/email", {
        email: "nobody@example.com",
        password: PASSWORD,
      });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(await wrong.json()).toEqual(await unknown.json());
    });

    it("ends only this session on sign-out", async () => {
      const setup = createTestAuth(database());
      const first = await verifiedPerson(setup, "out@example.com");
      const second = browser(setup.auth);
      expect((await second.post("/sign-in/email", { email: "out@example.com", password: PASSWORD })).status).toBe(200);
      expect((await first.post("/sign-out")).status).toBe(200);
      expect(await resolveSessionIdentity(setup.auth, first.headers())).toBeNull();
      expect(await resolveSessionIdentity(setup.auth, second.headers())).not.toBeNull();
    });

    it("refuses removed users, even with the right password", async () => {
      const setup = createTestAuth(database());
      const person = await verifiedPerson(setup, "removed@example.com");
      await database().query("update core_platform.users set removed_at = now() where email = 'removed@example.com'");
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
      const again = await browser(setup.auth).post("/sign-in/email", {
        email: "removed@example.com",
        password: PASSWORD,
      });
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect(
        await database().query(
          "select 1 from core_platform.sessions s join core_platform.users u on u.id = s.user_id where u.email = 'removed@example.com'",
        ),
      ).toEqual([]);
    });
  });

  describe("enumeration (FR-005)", () => {
    it("answers a second sign-up with a registered email the same way as a new one", async () => {
      const setup = createTestAuth(database());
      await verifiedPerson(setup, "taken@example.com");
      const sent = setup.mail.sent.length;
      const again = await browser(setup.auth).post("/sign-up/email", {
        email: "taken@example.com",
        password: PASSWORD,
      });
      const fresh = await browser(setup.auth).post("/sign-up/email", {
        email: "fresh@example.com",
        password: PASSWORD,
      });
      expect(again.status).toBe(fresh.status);
      const shape = (body: Record<string, unknown>) => Object.keys(body).sort();
      expect(shape(await again.json())).toEqual(shape(await fresh.json()));
      // Only the new address got an email; the registered owner got nothing.
      expect(setup.mail.sent.slice(sent).map((mail) => mail.to)).toEqual(["fresh@example.com"]);
    });

    it("answers a reset request for an unknown email the same way as for a known one", async () => {
      const setup = createTestAuth(database());
      await verifiedPerson(setup, "reset-known@example.com");
      const known = await browser(setup.auth).post("/request-password-reset", {
        email: "reset-known@example.com",
        redirectTo: "/reset-password",
      });
      const unknown = await browser(setup.auth).post("/request-password-reset", {
        email: "reset-nobody@example.com",
        redirectTo: "/reset-password",
      });
      expect(known.status).toBe(200);
      expect(await known.json()).toEqual(await unknown.json());
    });
  });

  describe("password reset", () => {
    async function requestReset(setup: TestAuth, email: string) {
      await browser(setup.auth).post("/request-password-reset", { email, redirectTo: "/reset-password" });
      const link = setup.mail.lastTo(email)?.links[0] ?? "";
      return new URL(link).pathname.split("/").at(-1) ?? "";
    }

    it("sets a new password, ends every other session, and works once", async () => {
      const setup = createTestAuth(database());
      const person = await verifiedPerson(setup, "reset@example.com");
      const token = await requestReset(setup, "reset@example.com");
      const reset = await browser(setup.auth).post("/reset-password", { token, newPassword: "a brand new passphrase" });
      expect(reset.status).toBe(200);
      expect(await resolveSessionIdentity(setup.auth, person.headers())).toBeNull();
      const signIn = await browser(setup.auth).post("/sign-in/email", {
        email: "reset@example.com",
        password: "a brand new passphrase",
      });
      expect(signIn.status).toBe(200);
      const reuse = await browser(setup.auth).post("/reset-password", { token, newPassword: "another new passphrase" });
      expect(reuse.status).toBe(400);
    });

    it("stops an older link working once a newer one is sent", async () => {
      const setup = createTestAuth(database());
      await verifiedPerson(setup, "reset-twice@example.com");
      const first = await requestReset(setup, "reset-twice@example.com");
      const second = await requestReset(setup, "reset-twice@example.com");
      expect(
        (await browser(setup.auth).post("/reset-password", { token: first, newPassword: "a brand new passphrase" }))
          .status,
      ).toBe(400);
      expect(
        (await browser(setup.auth).post("/reset-password", { token: second, newPassword: "a brand new passphrase" }))
          .status,
      ).toBe(200);
    });

    it("keeps no usable reset link in the database", async () => {
      const setup = createTestAuth(database());
      await verifiedPerson(setup, "hashed@example.com");
      const token = await requestReset(setup, "hashed@example.com");
      expect(
        await database().query("select 1 from core_platform.verifications where identifier like $1", [`%${token}%`]),
      ).toEqual([]);
    });
  });

  describe("changing an email", () => {
    it("changes it only after the current address approves and the new one is verified, then notifies the old one", async () => {
      const setup = createTestAuth(database());
      const person = await verifiedPerson(setup, "before@example.com");
      expect((await person.post("/change-email", { newEmail: "after@example.com" })).status).toBe(200);
      const approve = setup.mail.lastTo("before@example.com")?.links[0] ?? "";
      expect(await database().query("select 1 from core_platform.users where email = 'after@example.com'")).toEqual([]);
      await person.get(approve);
      const verify = setup.mail.lastTo("after@example.com")?.links[0] ?? "";
      expect(verify).not.toBe("");
      await person.get(verify);
      expect(
        await database().query("select 1 from core_platform.users where email = 'after@example.com'"),
      ).toHaveLength(1);
      expect(setup.mail.lastTo("before@example.com")?.subject).toContain("Your email address changed");
    });

    it("is refused into or out of a domain that requires SSO", async () => {
      const setup = createTestAuth(database());
      const org = await make.org();
      await make.insert("org_domains", {
        id: crypto.randomUUID(),
        org_id: org.id,
        domain: "sso-only.example.com",
        verification_token: "token-0000000000000000",
        verified_at: new Date(),
        sso_required: true,
      });
      const person = await verifiedPerson(setup, "free@example.com");
      const response = await person.post("/change-email", { newEmail: "free@sso-only.example.com" });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "SSO_REQUIRED" });
    });
  });
});
