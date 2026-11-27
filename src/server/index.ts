/**
 * `@avrik-ai/core-platform/server`: authentication for product consoles and APIs (specs/003-authentication/contracts/
 * server-auth.md). Server code only. Named exports only.
 */
import "server-only";

// The extension API (feature 012, specs/012-editions-extension-points/contracts/extensions.md), reserved for
// extensions signed by Avrik.
export type { DescribedRoute, RouteApi } from "./api/describe";
export { type ErrorCode, errorResponse, RateLimitedError } from "./api/errors";
export { type CorePlatformAudit, createCorePlatformAudit } from "./audit/create-audit";
export { type AuditExport, AuditExportTooLargeError, exportAuditRecords } from "./audit/export";
export type { AuditFilters } from "./audit/query";
export {
  type AuditPage,
  type AuditRecordDetail,
  type AuditRecordSummary,
  getAuditRecord,
  listAuditRecords,
} from "./audit/records";
export { type AuditRetention, applyAuditRetention, getAuditRetention } from "./audit/retention";
export type { AppleOptions } from "./auth/apple";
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
export type { AuthHook, AuthParts, OrgEntryInput } from "./auth/internals";
export { consoleMailer, type Mailer, type MailMessage } from "./auth/mailer";
export { type SwitchOrgResult, switchOrg } from "./auth/orgs";
export { SignInRequirementError } from "./auth/requirements";
export {
  SIGN_IN_METHODS,
  SignInConfigError,
  type SignInMethod,
  type SignInOptions,
  type SocialProvidersOptions,
  signInFromEnvironment,
} from "./auth/sign-in-methods";
export { getEnabledProviders, getSignInMethods, getSignInOptions, type SocialProviderId } from "./auth/social";
export {
  type Access,
  type AuditRecorder,
  authorizeRequest,
  type Capabilities,
  getAccess,
  type ModuleEvent,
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
export { AuditWriteError } from "./authz/audit";
/** A Cedar string literal, for rule kinds that compile conditions (feature 012). */
export { cedarString } from "./authz/compiler";
export { type CorePlatformAuthz, type CorePlatformAuthzOptions, createCorePlatformAuthz } from "./authz/create-authz";
export {
  type ActionDeclaration,
  type ActionLevel,
  type AttributeDeclaration,
  type BuiltInRoleDeclaration,
  defineModuleAuthorization,
  type EventDeclaration,
  type ModuleAuthorization,
  type ResourceRef,
  type ResourceTypeDeclaration,
} from "./authz/declarations";
export { EventRefusedError } from "./authz/events";
export { type EffectivePermissions, type Explanation, effectivePermissions, simulate } from "./authz/explain";
export { type AuthorizationCase, authorizationMatrix } from "./authz/matrix";
export type { GuardrailSettings, PermissionRule } from "./authz/rules";
export type { DefinedResourceType } from "./authz/schema";
export { type CloudTemporaryAccess, cloudAccess, type UsableCloudAccount, usableCloudAccounts } from "./cloud/access";
export {
  type CloudAccountDetails,
  type CloudAccountList,
  disconnectCloudAccount,
  getCloudAccount,
  listCloudAccounts,
  testCloudAccount,
  updateCloudAccount,
} from "./cloud/accounts";
export { checkCloudAccounts } from "./cloud/checks";
export type {
  CloudAccountSummary,
  CloudCheck,
  CloudConnectionSummary,
  CloudScope,
} from "./cloud/common";
export {
  type CloudConnectionSetup,
  completeCloudConnection,
  deleteCloudConnection,
  getCloudConnection,
  restartCloudConnection,
  startCloudConnection,
} from "./cloud/connections";
export {
  type CloudConnectErrorCode,
  CloudConnectionError,
  CloudSetupError,
  CloudUnavailableError,
  type CorePlatformCloud,
  type CorePlatformCloudOptions,
  createCorePlatformCloud,
} from "./cloud/create-cloud";
export { type AwsProviderOptions, awsProvider } from "./cloud/providers/aws";
export type { CloudProvider } from "./cloud/providers/provider";
export { type CloudSimulator, type SimulatedBehavior, simulatedAwsProvider } from "./cloud/providers/simulated";
export { type CloudSetup, getCloudSetup, updateCloudSetup } from "./cloud/setup";
export {
  type Console,
  type ConsoleOptions,
  consoleAccess,
  createConsole,
} from "./console/create-console";
export type { ConsoleRoute, RouteKind } from "./console/routes";
export type {
  ConsoleContext,
  LandingPageProps,
  ModuleAdminPageProps,
  ModulePageProps,
  SearchParams,
} from "./console/types";
export {
  type AppMemberRow,
  type AppRow,
  createApp,
  getApp,
  listAppMembers,
  listAppRoles,
  listApps,
  removeApp,
  searchPeopleForApp,
  updateApp,
} from "./directory/apps";
export {
  type AppModule,
  type AppModuleCloud,
  AppModuleDeclarationError,
  type AppModuleSummary,
  type CorePlatformDirectory,
  type CorePlatformDirectoryOptions,
  createCorePlatformDirectory,
  defineAppModule,
} from "./directory/create-directory";
export {
  type Home,
  homeFor,
  type MyApp,
  type MyOrg,
  myApps,
  myOrgs,
  recordAppUsed,
  requireApp,
} from "./directory/home";
export {
  acceptInvitation,
  getInvitation,
  type InviteResult,
  inviteMembers,
  resendInvitation,
  revokeInvitation,
} from "./directory/invitations";
export {
  createMyToken,
  getPreferences,
  getProfile,
  imageUrlFor,
  listMyTokens,
  type MyAccess,
  myAccess,
  type OrgView,
  orgView,
  type PersonalTokenRow,
  type Preferences,
  type Profile,
  revokeMyToken,
  rotateMyToken,
  setProfilePicture,
  updatePreferences,
  updateProfile,
} from "./directory/me";
export {
  getMember,
  leaveOrg,
  listMembers,
  type MemberRole,
  type MemberRow,
  reactivateMember,
  removeMember,
  suspendMember,
} from "./directory/members";
export {
  type AppModuleState,
  getModuleSettings,
  listAppModules,
  listOrgModules,
  saveModuleSettings,
  setModuleEnabled,
} from "./directory/modules";
export { InstallationModeError, type OrgMode } from "./directory/org-mode";
export {
  type AuditRetentionDays,
  cancelOrgDeletion,
  createOrg,
  getOrgSettings,
  type OrgSettings,
  orgCreationAllowed,
  orgDeletion,
  scheduleOrgDeletion,
  setOrgLogo,
  updateOrgSettings,
} from "./directory/orgs";
export { type ProvisioningApi, type ProvisioningAudit, ProvisioningError } from "./directory/provisioning";
export { type SesClient, type SesMailerOptions, sesMailer } from "./directory/ses-mailer";
export {
  addTeamMembers,
  createTeam,
  getTeam,
  listTeams,
  removeTeam,
  removeTeamMember,
  type TeamDetail,
  type TeamRow,
  updateTeam,
} from "./directory/teams";
export type { ExtensionCertificate } from "./extensions/certificate";
export { defineExtension } from "./extensions/define-extension";
export { ExtensionDeclarationError, ExtensionServiceError, SecretUnreadableError } from "./extensions/errors";
export { extensionServices } from "./extensions/services";
export type {
  ActionUse,
  Extension,
  ExtensionActionDeclaration,
  ExtensionActor,
  ExtensionAdminItem,
  ExtensionAuthorization,
  ExtensionDashboard,
  ExtensionDeclaration,
  ExtensionLicenseView,
  ExtensionServices,
  ExtensionUnlicensed,
  ProvisioningContribution,
  SignInOption,
  SignInProvider,
  SignInRequirement,
} from "./extensions/types";
export type { KeyStatus, KeySummary, ServiceAccountSummary } from "./keys/common";
export { type CorePlatformKeys, type CorePlatformKeysOptions, createCorePlatformKeys } from "./keys/create-keys";
export { checkExpiringKeys } from "./keys/expiry";
export { createKey, revokeKey, rotateKey } from "./keys/keys";
export {
  createServiceAccount,
  getServiceAccount,
  listServiceAccounts,
  removeServiceAccount,
  type ServiceAccountAssignment,
  type ServiceAccountDetails,
  type ServiceAccountList,
  setServiceAccountStatus,
  updateServiceAccount,
} from "./keys/service-accounts";
export type { CorePlatformLicensing, LicensingOptions } from "./license/create-licensing";
export type { Grant } from "./license/grants";
export {
  addLicenseKey,
  type LicenseView,
  licenseKeysFor,
  licenseView,
  removeLicenseKey,
} from "./license/keys-store";
export { assignSeat, releaseSeat } from "./license/seats";
export type { LicenseNotice } from "./license/shell";
export type { LicenseStage } from "./license/stage";
export { type JsonWebKeySet, type LicenseCheck, type LicenseRefusal, verifyLicense } from "./license/verify";
export { type OrgTenant, orgTenant } from "./security/tenant";
export {
  environmentKeys,
  type InstallationKey,
  type KeyProvider,
  type Keyring,
  KeyUnavailableError,
} from "./trust/keys";
export type { TrustOptions } from "./trust/runtime";
export { type SealedQuery, withSealedSql } from "./trust/sealed-sql";
export { TrustNotReadyError } from "./trust/upgrade";
