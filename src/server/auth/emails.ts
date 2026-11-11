/**
 * Authentication emails, in text and HTML, with the product's name, logo and primary color (FR-030). Email clients
 * don't support CSS variables, so the colors are literal values: the brand's, or neutral defaults. That's why
 * scripts/check-tokens.ts skips this file.
 */
import "server-only";

import type { MailMessage } from "./mailer";

export type BrandEmailOptions = {
  /** Shown as the sender and in each email. Defaults to "core-platform". */
  name?: string;
  /** An absolute URL to the logo image. */
  logoUrl?: string;
  /** A hex color for the button, such as "#2563eb". */
  primaryColor?: string;
  /** A line under each email, such as "Forecast by Avrik AI" (feature 007). */
  footer?: string;
  /** A CSS font stack for the email's text (feature 007). */
  fontFamily?: string;
};

const DEFAULT_PRIMARY = "#18181b";
const TEXT = "#18181b";
const MUTED = "#71717a";
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type EmailContent = {
  to: string;
  subject: string;
  intro: string;
  action?: { label: string; url: string };
  outro: string;
};

/** Renders a branded email; also used by feature 005's invitation and deletion emails. */
export function renderEmail(brand: BrandEmailOptions | undefined, content: EmailContent): MailMessage {
  const name = brand?.name ?? "core-platform";
  const primary = brand?.primaryColor && HEX_COLOR.test(brand.primaryColor) ? brand.primaryColor : DEFAULT_PRIMARY;
  const logo = brand?.logoUrl?.startsWith("https://")
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(name)}" height="32" style="display:block;margin-bottom:24px">`
    : `<p style="font-size:18px;font-weight:600;margin:0 0 24px">${escapeHtml(name)}</p>`;
  const button = content.action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(content.action.url)}" style="background:${primary};color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${escapeHtml(content.action.label)}</a></p>
<p style="color:${MUTED};font-size:12px">Or paste this link into your browser: ${escapeHtml(content.action.url)}</p>`
    : "";
  const font = brand?.fontFamily ? `;font-family:${escapeHtml(brand.fontFamily)}` : "";
  const footer = brand?.footer
    ? `<p style="color:${MUTED};font-size:12px;margin-top:32px">${escapeHtml(brand.footer)}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:32px;color:${TEXT};font-size:14px;line-height:1.5${font}">
${logo}<p>${escapeHtml(content.intro)}</p>${button}<p style="color:${MUTED}">${escapeHtml(content.outro)}</p>${footer}
</body></html>`;
  const text = [
    content.intro,
    ...(content.action ? ["", `${content.action.label}: ${content.action.url}`] : []),
    "",
    content.outro,
    "",
    `— ${name}`,
    ...(brand?.footer ? ["", brand.footer] : []),
  ].join("\n");
  return { to: content.to, subject: `${content.subject} — ${name}`, text, html };
}

export function verificationEmail(brand: BrandEmailOptions | undefined, input: { to: string; url: string }) {
  return renderEmail(brand, {
    to: input.to,
    subject: "Verify your email address",
    intro: "Confirm your email address to finish setting up your account.",
    action: { label: "Verify email address", url: input.url },
    outro: "The link works once and expires in 1 hour. If you didn't sign up, you can ignore this email.",
  });
}

export function resetPasswordEmail(brand: BrandEmailOptions | undefined, input: { to: string; url: string }) {
  return renderEmail(brand, {
    to: input.to,
    subject: "Reset your password",
    intro: "Someone asked to reset the password for this account.",
    action: { label: "Choose a new password", url: input.url },
    outro:
      "The link works once and expires in 1 hour. If it wasn't you, ignore this email: your password stays the same.",
  });
}

/** Sent to the current address, which must approve a change before the new address is verified. */
export function changeEmailConfirmation(
  brand: BrandEmailOptions | undefined,
  input: { to: string; newEmail: string; url: string },
) {
  return renderEmail(brand, {
    to: input.to,
    subject: "Approve your email change",
    intro: `Someone asked to change this account's email address to ${input.newEmail}.`,
    action: { label: "Approve the change", url: input.url },
    outro: "If it wasn't you, ignore this email and change your password: your email address stays the same.",
  });
}

/** Sent to the old address once a change takes effect. */
export function emailChangedNotice(brand: BrandEmailOptions | undefined, input: { to: string; newEmail: string }) {
  return renderEmail(brand, {
    to: input.to,
    subject: "Your email address changed",
    intro: `This account's email address is now ${input.newEmail}.`,
    outro: "If you didn't make this change, contact your administrator.",
  });
}
