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
export {
  type Access,
  authorizeRequest,
  type Capabilities,
  getAccess,
  paginateAuthorized,
  type RequestScope,
  requireAccess,
} from "./authz/access";
export {
  type AssignmentSummary,
  assignRole,
  listAssignments,
  type PrincipalRef,
  unassignRole,
} from "./authz/admin";
export {
  copyRole,
  createRole,
  getPermissionSet,
  getRole,
  listPermissionSets,
  listRoles,
  type PermissionSetDetail,
  type PermissionSetDraft,
  type PermissionSetPreview,
  type PermissionSetSummary,
  type PermissionSetVersionInfo,
  previewPermissionSet,
  type RoleSummary,
  removePermissionSet,
  removeRole,
  rollbackPermissionSet,
  savePermissionSet,
  updateRole,
} from "./authz/admin-sets";
export { type CorePlatformAuthz, type CorePlatformAuthzOptions, createCorePlatformAuthz } from "./authz/create-authz";
export {
  type ActionDeclaration,
  type ActionLevel,
  type AttributeDeclaration,
  type BuiltInRoleDeclaration,
  defineModuleAuthorization,
  type ModuleAuthorization,
  type ResourceRef,
  type ResourceTypeDeclaration,
} from "./authz/declarations";
export { type EffectivePermissions, type Explanation, effectivePermissions, simulate } from "./authz/explain";
export { type AuthorizationCase, authorizationMatrix } from "./authz/matrix";
export type { GuardrailSettings, PermissionRule } from "./authz/rules";
