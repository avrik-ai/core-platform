/**
 * `@avrik/core-platform/server`: authentication for product consoles and APIs (specs/003-authentication/contracts/
 * server-auth.md). Server code only. Named exports only.
 */
import "server-only";

export {
  type CorePlatformAuth,
  type CorePlatformAuthOptions,
  createCorePlatformAuth,
} from "./auth/create-auth";
export type { BrandEmailOptions } from "./auth/emails";
export {
  authenticateRequest,
  type Principal,
  type RequestIdentity,
  requireSession,
  unauthenticated,
} from "./auth/identity";
export { consoleMailer, type Mailer, type MailMessage } from "./auth/mailer";
export { type SwitchOrgResult, switchOrg } from "./auth/orgs";
export { getEnabledProviders, type SocialProviderId } from "./auth/social";
