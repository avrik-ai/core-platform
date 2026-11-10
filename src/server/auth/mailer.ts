/**
 * Authentication emails go through a pluggable mailer (FR-031). Production adapters, such as Amazon SES, arrive with
 * feature 005. consoleMailer is for development and tests.
 */
import "server-only";

import { appendFile } from "node:fs/promises";

export type MailMessage = { to: string; subject: string; text: string; html: string };
export type Mailer = { send(message: MailMessage): Promise<void> };

let warnedInProduction = false;

/**
 * Logs each email. With `file`, or CORE_PLATFORM_MAIL_FILE, also appends it as one JSON line to that file, where tests
 * read links from. Emails hold sign-in links, so don't use it in production.
 */
export function consoleMailer(options: { file?: string } = {}): Mailer {
  const file = options.file ?? process.env.CORE_PLATFORM_MAIL_FILE;
  return {
    async send(message) {
      if (process.env.NODE_ENV === "production" && !warnedInProduction) {
        warnedInProduction = true;
        console.warn("[core-platform] consoleMailer writes sign-in links to the log. Configure a real mailer.");
      }
      console.info(`[core-platform] email to ${message.to}: ${message.subject}\n${message.text}`);
      if (file) await appendFile(file, `${JSON.stringify({ ...message, sentAt: new Date().toISOString() })}\n`);
    },
  };
}
