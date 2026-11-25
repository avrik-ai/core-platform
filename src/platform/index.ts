/**
 * `@avrik-ai/core-platform/platform`: platform screens for product consoles. Feature 003 adds the authentication
 * screens (specs/003-authentication/contracts/screens-cli-go.md); feature 007 adds defineModule and the console shell
 * (specs/007-module-system-console-shell/contracts/console.md, shell.md).
 */

export { AuditLogScreen, type AuditLogScreenProps } from "./audit/audit-log-screen";
export { ChooseOrgScreen } from "./auth/choose-org-screen";
export type { AuthScreenPaths, AuthScreenProps, SocialProvider } from "./auth/client";
export { ForgotPasswordScreen } from "./auth/forgot-password-screen";
export { NoOrgScreen } from "./auth/no-org-screen";
export { ResetPasswordScreen } from "./auth/reset-password-screen";
export { SignInScreen, type SignInScreenProps } from "./auth/sign-in-screen";
export { SignUpScreen, type SignUpScreenProps } from "./auth/sign-up-screen";
export { VerifyEmailScreen } from "./auth/verify-email-screen";
export { AccessProvider, Can, type Capabilities, Gate, type ModuleStates, useAccess } from "./authz/access-provider";
export type { PrincipalRef, ScreenProps as AuthzScreenProps } from "./authz/api";
export { PermissionSetsScreen } from "./authz/permission-sets-screen";
export { RolesScreen } from "./authz/roles-screen";
export { EffectivePermissionsScreen, PolicySimulatorScreen } from "./authz/simulator-screens";
export { CloudAccountSelect, type CloudAccountSelectProps } from "./cloud/cloud-account-select";
export { CloudAccountsScreen, type CloudAccountsScreenProps } from "./cloud/cloud-accounts-screen";
export { CloudSetupScreen, type CloudSetupScreenProps } from "./cloud/cloud-setup-screen";
export type { DirectoryScreenProps } from "./directory/api";
export {
  AppSettingsScreen,
  type AppSettingsScreenProps,
  type ModuleSettingsTabProps,
} from "./directory/app-settings-screen";
export { AppsScreen } from "./directory/apps-screen";
export { InvitationScreen, type InvitationScreenProps } from "./directory/invitation-screen";
export { MembersScreen } from "./directory/members-screen";
export { NoAccessScreen, type NoAccessScreenProps } from "./directory/no-access-screen";
export { CreateOrgScreen, OrgDeletionScreen, OrgSettingsScreen } from "./directory/org-screens";
export {
  AccountSecurityScreen,
  MyAccessScreen,
  OrganizationScreen,
  PersonalTokensScreen,
  PreferencesScreen,
  ProfileScreen,
} from "./directory/settings-screens";
export { AppSwitcher, type AppSwitcherProps, OrgSwitcher, type OrgSwitcherProps } from "./directory/switchers";
export { TeamsScreen } from "./directory/teams-screen";
export { ServiceAccountsScreen, type ServiceAccountsScreenProps } from "./keys/service-accounts-screen";
export { type LicenseViewData, useLicenseApi } from "./license/api";
export { LicenseScreen, type LicenseScreenProps } from "./license/license-screen";
export { StageBadge } from "./license/stage-badge";
export {
  ConsoleDeclarationError,
  defineModule,
  type IconComponent,
  type Loader,
  type Module,
  type ModuleAdminItem,
  type ModuleDashboard,
  type ModuleDeclaration,
  type ModuleNavItem,
  type ModulePage,
} from "./module/define-module";
export { OrgTenantScreen, type OrgTenantScreenProps } from "./security/org-tenant-screen";
export { Breadcrumbs, type Crumb } from "./shell/breadcrumbs";
export { CommandPalette, type PaletteItem } from "./shell/command-palette";
export {
  ConsoleContextProvider,
  type ConsoleContextValue,
  useConsoleContext,
  useConsoleFetch,
} from "./shell/console-context";
export { ConsoleError } from "./shell/console-error";
export { ConsoleHeader } from "./shell/console-header";
export { ConsoleSidebar, type ConsoleSidebarProps, type NavEntry } from "./shell/console-sidebar";
export { type HomeTab, HomeTabs } from "./shell/home-tabs";
export { type LicenseNoticeItem, LicenseNotices } from "./shell/license-notices";
export { LockedScreen } from "./shell/locked-screen";
export {
  ModuleNotIncludedScreen,
  ModuleUnavailableScreen,
  type ModuleUnavailableScreenProps,
  type ModuleUnavailableVariant,
} from "./shell/module-unavailable-screen";
export { ReadOnlyNotice } from "./shell/read-only-notice";
export { SetupScreen } from "./shell/setup-screen";
export { TamperNotice } from "./shell/tamper-notice";
export { ThemeToggle } from "./shell/theme-toggle";
