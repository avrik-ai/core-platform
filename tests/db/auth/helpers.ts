/**
 * Helpers for the authentication integration tests (tasks T005). Each test file gets its own migrated database
 * (../helpers.ts), an auth instance on it, and a mailer that keeps emails in memory.
 */
import { vi } from "vitest";

import {
  type CorePlatformAuth,
  type CorePlatformAuthOptions,
  createCorePlatformAuth,
} from "../../../src/server/auth/create-auth.ts";
import type { Mailer, MailMessage } from "../../../src/server/auth/mailer.ts";
import type { TestDatabase } from "../helpers.ts";
import { readFileSync } from "node:fs";

export const BASE_URL = "http://localhost:3100";
export const TEST_SECRET = "test-secret-that-is-at-least-32-characters-long";

export type SentMail = MailMessage & { links: string[] };

function withLinks(message: MailMessage): SentMail {
  return { ...message, links: [...message.text.matchAll(/https?:\/\/\S+/g)].map((match) => match[0]) };
}

/** A mailer that records what it sends. */
export function memoryMailer(): Mailer & { sent: SentMail[]; lastTo(to: string): SentMail | undefined } {
  const sent: SentMail[] = [];
  return {
    sent,
    async send(message) {
      sent.push(withLinks(message));
    },
    lastTo(to) {
      return sent.filter((message) => message.to === to.toLowerCase() || message.to === to).at(-1);
    },
  };
}

/** Emails that consoleMailer appended to a file, with their links. */
export function readMail(file: string): SentMail[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => withLinks(JSON.parse(line) as MailMessage));
}

export type TestAuth = { auth: CorePlatformAuth; mail: ReturnType<typeof memoryMailer> };

/** An auth instance on a migrated test database. Self sign-up is on unless the options say otherwise. */
export function createTestAuth(database: TestDatabase, options: Partial<CorePlatformAuthOptions> = {}): TestAuth {
  const mail = memoryMailer();
  const auth = createCorePlatformAuth({
    db: database.db as unknown as CorePlatformAuthOptions["db"],
    baseURL: BASE_URL,
    secret: TEST_SECRET,
    mailer: mail,
    selfSignUp: true,
    ...options,
  });
  return { auth, mail };
}

/**
 * Fakes only Date, so session and token expiry can be tested while timers and the database keep working. Returns a
 * function that moves the clock.
 */
export function withClock(date: Date = new Date()) {
  vi.useFakeTimers({ toFake: ["Date"], now: date });
  return {
    advance(ms: number) {
      vi.setSystemTime(new Date(Date.now() + ms));
    },
    restore() {
      vi.useRealTimers();
    },
  };
}

let browsers = 0;

/**
 * A browser: it keeps cookies between requests and sends the Origin header Better Auth checks (FR-032). Each one has
 * its own address, so per-source rate limits don't carry over between tests.
 */
export function browser(auth: CorePlatformAuth, options: { origin?: string; ip?: string } = {}) {
  const origin = options.origin ?? BASE_URL;
  browsers++;
  const ip = options.ip ?? `10.${(process.pid >> 8) % 250}.${process.pid % 250}.${browsers % 250}`;
  const cookies = new Map<string, string>();
  async function request(path: string, init: RequestInit & { json?: unknown } = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("origin")) headers.set("origin", origin);
    if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", ip);
    if (cookies.size > 0) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    const url = path.startsWith("http") ? path : `${BASE_URL}${path.startsWith("/api/") ? "" : "/api/auth"}${path}`;
    const handle = new URL(url).pathname.startsWith("/api/core-platform/v1") ? auth.apiHandler : auth.handler;
    const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")) as keyof typeof handle;
    const response = await handle[method](new Request(url, { ...init, method, headers, body, redirect: "manual" }));
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const [name, ...rest] = (pair ?? "").split("=");
      if (!name) continue;
      const value = rest.join("=");
      if (value === "" || /max-age=0/i.test(cookie)) cookies.delete(name.trim());
      else cookies.set(name.trim(), value);
    }
    return response;
  }
  return {
    cookies,
    request,
    get: (path: string, init: RequestInit = {}) => request(path, { ...init, method: "GET" }),
    post: (path: string, json: unknown = {}, init: RequestInit = {}) =>
      request(path, { ...init, method: "POST", json }),
    /** The headers a server component would see, for requireSession-style calls. */
    headers() {
      return new Headers({ cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") });
    },
  };
}

/** Calls the handler once, without cookies. */
export function request(auth: CorePlatformAuth, path: string, init: RequestInit & { json?: unknown } = {}) {
  return browser(auth).request(path, init);
}
