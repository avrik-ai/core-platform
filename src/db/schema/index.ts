/** Every platform table and its row types. drizzle-kit reads this file (drizzle.config.ts). */
import { apiKeys, policies, roleAssignments, roles, serviceAccounts } from "./access";
import { apps, cloudAccounts, entitlements } from "./apps";
import { auditLog } from "./audit";
import { accounts, jwks, rateLimits, sessions, signInFailures, verifications } from "./auth";
import { authzVersions, backendCredentials, permissionSets, permissionSetVersions, rolePermissionSets } from "./authz";
import { cloudAccountApps, cloudAccountChecks, cloudConnections } from "./cloud";
import { images, invitations } from "./directory";
import { orgMembers, orgs, users } from "./identity";
import { apiKeyRate, apiKeyRefusals, installationSettings } from "./keys";
import { installation, licenseNotices, licenses, moduleSeats } from "./license";
import { moduleRegistry } from "./modules";
import {
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimRequestCounts,
  scimSubjects,
  scimTokens,
  scimUsers,
  teamScimLinks,
} from "./scim";
import { signInRequirements } from "./sign-in-requirements";
import { orgDomains, ssoProviders } from "./sso";
import { teamMembers, teams } from "./teams";
import {
  auditInbox,
  auditSegments,
  backendIdentities,
  inboxStreams,
  publishedBundles,
  publishedKeys,
  publishedManifest,
  sealedExtensionTables,
  trustKeys,
  trustMeta,
} from "./trust";

export { corePlatform } from "./columns";
export {
  accounts,
  apiKeyRate,
  apiKeyRefusals,
  apiKeys,
  apps,
  auditInbox,
  auditLog,
  auditSegments,
  authzVersions,
  backendCredentials,
  backendIdentities,
  cloudAccountApps,
  cloudAccountChecks,
  cloudAccounts,
  cloudConnections,
  entitlements,
  images,
  inboxStreams,
  installation,
  installationSettings,
  invitations,
  jwks,
  licenseNotices,
  licenses,
  moduleRegistry,
  moduleSeats,
  orgDomains,
  orgMembers,
  orgs,
  permissionSets,
  permissionSetVersions,
  policies,
  publishedBundles,
  publishedKeys,
  publishedManifest,
  rateLimits,
  roleAssignments,
  rolePermissionSets,
  roles,
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimRequestCounts,
  scimSubjects,
  scimTokens,
  scimUsers,
  sealedExtensionTables,
  serviceAccounts,
  sessions,
  signInFailures,
  signInRequirements,
  ssoProviders,
  teamMembers,
  teamScimLinks,
  teams,
  trustKeys,
  trustMeta,
  users,
  verifications,
};

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Org = typeof orgs.$inferSelect;
export type NewOrg = typeof orgs.$inferInsert;
export type OrgMember = typeof orgMembers.$inferSelect;
export type NewOrgMember = typeof orgMembers.$inferInsert;
export type Team = typeof teams.$inferSelect;
export type NewTeam = typeof teams.$inferInsert;
export type TeamMember = typeof teamMembers.$inferSelect;
export type NewTeamMember = typeof teamMembers.$inferInsert;
export type App = typeof apps.$inferSelect;
export type NewApp = typeof apps.$inferInsert;
export type Entitlement = typeof entitlements.$inferSelect;
export type NewEntitlement = typeof entitlements.$inferInsert;
export type CloudAccount = typeof cloudAccounts.$inferSelect;
export type NewCloudAccount = typeof cloudAccounts.$inferInsert;
export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;
export type Policy = typeof policies.$inferSelect;
export type NewPolicy = typeof policies.$inferInsert;
export type ServiceAccount = typeof serviceAccounts.$inferSelect;
export type NewServiceAccount = typeof serviceAccounts.$inferInsert;
export type RoleAssignment = typeof roleAssignments.$inferSelect;
export type NewRoleAssignment = typeof roleAssignments.$inferInsert;
export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;
export type AuditRecord = typeof auditLog.$inferSelect;
export type NewAuditRecord = typeof auditLog.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type SignInRequirementRow = typeof signInRequirements.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;
export type Image = typeof images.$inferSelect;
export type ModuleRegistryEntry = typeof moduleRegistry.$inferSelect;
export type NewModuleRegistryEntry = typeof moduleRegistry.$inferInsert;
export type CloudConnection = typeof cloudConnections.$inferSelect;
export type CloudAccountApp = typeof cloudAccountApps.$inferSelect;
export type CloudAccountCheck = typeof cloudAccountChecks.$inferSelect;
export type InstallationSettings = typeof installationSettings.$inferSelect;
export type { CloudCheckWarning } from "./cloud";
export type Installation = typeof installation.$inferSelect;
export type License = typeof licenses.$inferSelect;
export type NewLicense = typeof licenses.$inferInsert;
export type ModuleSeat = typeof moduleSeats.$inferSelect;
export type NewModuleSeat = typeof moduleSeats.$inferInsert;
export type LicenseNotice = typeof licenseNotices.$inferSelect;
export type NewLicenseNotice = typeof licenseNotices.$inferInsert;
