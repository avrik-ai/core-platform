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
