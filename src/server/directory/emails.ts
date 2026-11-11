/**
 * Feature 005's emails (FR-005, FR-022c), branded like feature 003's: an invitation, and the notice every Org Owner
 * gets when the org is scheduled for deletion.
 */
import "server-only";

import { type BrandEmailOptions, renderEmail } from "../auth/emails";

export function invitationEmail(
  brand: BrandEmailOptions | undefined,
  input: {
    to: string;
    url: string;
    orgName: string;
    inviterName: string | null;
    message: string | null;
    expiresAt: Date;
  },
) {
  const who = input.inviterName ? `${input.inviterName} invited you` : "You've been invited";
  const note = input.message ? ` Their message: "${input.message}"` : "";
  return renderEmail(brand, {
    to: input.to,
    subject: `Join ${input.orgName}`,
    intro: `${who} to join ${input.orgName}.${note}`,
    action: { label: "Accept the invitation", url: input.url },
    outro: `The link works once, for ${input.to} only, until ${input.expiresAt.toUTCString()}. If you weren't expecting it, you can ignore this email.`,
  });
}

export function deletionScheduledEmail(
  brand: BrandEmailOptions | undefined,
  input: { to: string; url: string; orgName: string; scheduledBy: string; restorableUntil: Date },
) {
  return renderEmail(brand, {
    to: input.to,
    subject: `${input.orgName} is scheduled for deletion`,
    intro: `${input.scheduledBy} scheduled ${input.orgName} for deletion. Its members can no longer reach it.`,
    action: { label: "Review or cancel the deletion", url: input.url },
    outro: `As an Org Owner, you can cancel it until ${input.restorableUntil.toUTCString()}. After that, only your installation's operator can restore it.`,
  });
}

/**
 * The brand for one org's emails: the product's, with the org's accent as the button color when the console allows org
 * customization (feature 007, FR-031). The org's logo isn't used, because pictures are served through links that expire.
 */
export function orgEmailBrand(
  brand: BrandEmailOptions | undefined,
  customization: unknown,
  accentColor: string | null | undefined,
): BrandEmailOptions | undefined {
  return customization && accentColor ? { ...brand, primaryColor: accentColor } : brand;
}
