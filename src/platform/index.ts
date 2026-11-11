/**
 * `@avrik/core-platform/platform`: platform screens for product consoles. Feature 003 adds the authentication
 * screens (specs/003-authentication/contracts/screens-cli-go.md); feature 007 adds the console shell.
 */

export { ChooseOrgScreen } from "./auth/choose-org-screen";
export type { AuthScreenPaths, AuthScreenProps, SocialProvider } from "./auth/client";
export { ForgotPasswordScreen } from "./auth/forgot-password-screen";
export { NoOrgScreen } from "./auth/no-org-screen";
export { ResetPasswordScreen } from "./auth/reset-password-screen";
export { SignInScreen, type SignInScreenProps } from "./auth/sign-in-screen";
export { SignUpScreen, type SignUpScreenProps } from "./auth/sign-up-screen";
export { VerifyEmailScreen } from "./auth/verify-email-screen";
export { AccessProvider, Can, type Capabilities, Gate, useAccess } from "./authz/access-provider";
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
