/**
 * Authentication emails go through a pluggable mailer (FR-031). Production adapters, such as Amazon SES, arrive with
 * feature 005. consoleMailer is for development and tests.
 */
import "server-only";

import { appendFile } from "node:fs/promises";

export type MailMessage = { to: string; subject: string; text: string; html: string };
export type Mailer = { send(message: MailMessage): Promise<void> };

/**
 * Logs each email. With `file`, or CORE_PLATFORM_MAIL_FILE, also appends it as one JSON line to that file, where tests
 * read links from. Emails hold sign-in and password reset links, so a production build refuses to send unless
 * `allowInProduction` or CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1 says it's a test or a local demo.
 */
export function consoleMailer(options: { file?: string; allowInProduction?: boolean } = {}): Mailer {
  const file = options.file ?? process.env.CORE_PLATFORM_MAIL_FILE;
  return {
    async send(message) {
      const allowed = options.allowInProduction === true || process.env.CORE_PLATFORM_ALLOW_CONSOLE_MAILER === "1";
      if (process.env.NODE_ENV === "production" && !allowed) {
        throw new Error(
          "[core-platform] consoleMailer would write sign-in links to the log, so it doesn't send in production. Configure a real mailer such as sesMailer(), or set CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1 for a test or local demo.",
        );
      }
      console.info(`[core-platform] email to ${message.to}: ${message.subject}\n${message.text}`);
      if (file) await appendFile(file, `${JSON.stringify({ ...message, sentAt: new Date().toISOString() })}\n`);
    },
  };
}
