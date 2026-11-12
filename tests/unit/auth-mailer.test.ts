// @vitest-environment node
/** The development mailer and the authentication email templates (FR-030, FR-031). */
import { afterAll, describe, expect, it, vi } from "vitest";

import { changeEmailConfirmation, resetPasswordEmail, verificationEmail } from "../../src/server/auth/emails.ts";
import { consoleMailer } from "../../src/server/auth/mailer.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// tests/.tmp is gitignored, so a fresh checkout doesn't have it.
mkdirSync(resolve(import.meta.dirname, "../.tmp"), { recursive: true });
const directory = mkdtempSync(join(resolve(import.meta.dirname, "../.tmp"), "mailer-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("consoleMailer", () => {
  it("logs each email and appends one JSON line per email to the file", async () => {
    const file = join(directory, "mail.jsonl");
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const mailer = consoleMailer({ file });
    await mailer.send({ to: "a@example.com", subject: "One", text: "first", html: "<p>first</p>" });
    await mailer.send({ to: "b@example.com", subject: "Two", text: "second", html: "<p>second</p>" });
    const lines = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((line) => [line.to, line.subject, line.text])).toEqual([
      ["a@example.com", "One", "first"],
      ["b@example.com", "Two", "second"],
    ]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
});

describe("consoleMailer in production", () => {
  it("refuses to send, unless a test or demo allows it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const message = { to: "a@example.com", subject: "Reset", text: "https://c.example.com/reset?t=1", html: "" };
    try {
      await expect(consoleMailer().send(message)).rejects.toThrow(/CORE_PLATFORM_ALLOW_CONSOLE_MAILER/);
      expect(log).not.toHaveBeenCalled();
      await expect(consoleMailer({ allowInProduction: true }).send(message)).resolves.toBeUndefined();
      vi.stubEnv("CORE_PLATFORM_ALLOW_CONSOLE_MAILER", "1");
      await expect(consoleMailer().send(message)).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("authentication emails", () => {
  const brand = { name: "Insights", logoUrl: "https://example.com/logo.png", primaryColor: "#2563eb" };

  it("carry the brand's name, logo and color, and the link in text and HTML", () => {
    const email = verificationEmail(brand, { to: "a@example.com", url: "https://console.example.com/verify?t=1" });
    expect(email.subject).toBe("Verify your email address — Insights");
    expect(email.text).toContain("https://console.example.com/verify?t=1");
    expect(email.html).toContain('src="https://example.com/logo.png"');
    expect(email.html).toContain("background:#2563eb");
  });

  it("escape what they show and ignore a color that isn't a hex value", () => {
    const email = changeEmailConfirmation(
      { name: "<b>Brand</b>", primaryColor: "red;background:url(x)" },
      { to: "a@example.com", newEmail: "x@example.com", url: "https://c.example.com/?a=1&b=<2>" },
    );
    expect(email.html).not.toContain("<b>Brand</b>");
    expect(email.html).toContain("&lt;b&gt;Brand&lt;/b&gt;");
    expect(email.html).toContain("a=1&amp;b=&lt;2&gt;");
    expect(email.html).not.toContain("url(x)");
  });

  it("use the default name without a brand, and never load a logo over plain HTTP", () => {
    const email = resetPasswordEmail({ logoUrl: "http://example.com/logo.png" }, { to: "a@example.com", url: "u" });
    expect(email.subject).toBe("Reset your password — core-platform");
    expect(email.html).not.toContain("<img");
  });
});
