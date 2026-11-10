/**
 * Passwords must be 12 to 128 characters (set in accounts.ts) and not on a list of common passwords, checked offline
 * so air-gapped installations work (FR-003, research R8). Better Auth stores only a scrypt hash.
 */
import "server-only";

import { APIError } from "better-auth/api";

import type { AuthParts } from "./internals";

let common: Promise<Set<string>> | undefined;

function commonPasswords(): Promise<Set<string>> {
  common ??= import("@zxcvbn-ts/language-common").then(
    (module) => new Set((module.dictionary["passwords-common"] as string[]).map((value) => value.toLowerCase())),
  );
  return common;
}

export async function isCommonPassword(password: string): Promise<boolean> {
  return (await commonPasswords()).has(password.toLowerCase());
}

const PASSWORD_FIELDS: Record<string, string> = {
  "/sign-up/email": "password",
  "/reset-password": "newPassword",
  "/change-password": "newPassword",
};

export function passwordParts(parts: AuthParts) {
  parts.before.push(async (ctx) => {
    const field = PASSWORD_FIELDS[ctx.path];
    const password = field ? ctx.body?.[field] : undefined;
    // Better Auth reports a password of the wrong length; this only checks the ones it would accept.
    if (typeof password !== "string" || password.length < 12 || password.length > 128) return;
    if (await isCommonPassword(password)) {
      throw new APIError("BAD_REQUEST", {
        code: "PASSWORD_TOO_COMMON",
        message: "That password is too common. Choose a different one.",
      });
    }
  });
}
