"use client";

import { type FormEvent, type ReactNode, useEffect, useState } from "react";

import { Button, FieldGroup, FieldSeparator } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import {
  type AuthScreenProps,
  authClient,
  errorMessage,
  PROVIDER_LABELS,
  type SocialProvider,
  safePath,
  screenPaths,
  searchParam,
} from "./client";
import { ErrorAlert, SubmitButton, TextField, TextLink } from "./form-parts";

export type SignInScreenProps = AuthScreenProps & {
  /** The social providers to offer: what getEnabledProviders(auth) returns (FR-009). */
  providers?: SocialProvider[];
  /** Extra ways to sign in, such as social providers and SSO, shown under the form. */
  children?: ReactNode;
};

/** Email and password sign-in (FR-001). Errors never say whether an email is registered (FR-005). */
export function SignInScreen(props: SignInScreenProps) {
  const paths = screenPaths(props);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [next, setNext] = useState(props.afterSignInPath ?? "/");
  const [ssoMode, setSsoMode] = useState(false);
  const [ssoRequired, setSsoRequired] = useState(false);
  const basePath = props.authBasePath ?? "/api/auth";

  /** Starts SSO for an email's domain, or for a provider an SSO_REQUIRED answer named (FR-015). */
  async function startSso(body: { email?: string; providerId?: string }, callbackURL: string) {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`${basePath}/sign-in/sso`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, callbackURL, errorCallbackURL: paths.signIn }),
      });
      const result = (await response.json().catch(() => ({}))) as { url?: string };
      if (response.ok && result.url) {
        window.location.assign(result.url);
        return;
      }
      setError(
        response.status === 404
          ? "There's no single sign-on for that email address. Sign in with your password instead."
          : "Your organization's identity provider can't be reached. Try again later.",
      );
    } catch {
      setError("Your organization's identity provider can't be reached. Try again later.");
    }
    setPending(false);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the page loads.
  useEffect(() => {
    const target = safePath(searchParam("callbackURL"), props.afterSignInPath ?? "/");
    setNext(target);
    // An invitation link passes the invited address (feature 005).
    const invited = searchParam("email");
    if (invited) setEmail(invited);
    // Social sign-in and SSO come back here with ?error= when they fail.
    const failure = searchParam("error");
    if (failure) setError(errorMessage({ code: failure }));
    // An SSO_REQUIRED answer's ssoUrl names the provider to use.
    const provider = searchParam("sso");
    if (provider && !failure) void startSso({ providerId: provider }, target);
  }, [props.afterSignInPath]);

  async function signInWith(provider: SocialProvider) {
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).signIn.social({
      provider,
      callbackURL: next,
      errorCallbackURL: paths.signIn,
    });
    if (failure) {
      setPending(false);
      setError(errorMessage(failure));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).signIn.email({
      email,
      password,
      callbackURL: `${paths.verifyEmail}?verified=1`,
    });
    if (failure) {
      setPending(false);
      setPassword("");
      if (failure.code === "SSO_REQUIRED") {
        setSsoRequired(true);
        return;
      }
      setError(errorMessage(failure));
      return;
    }
    window.location.assign(next);
  }

  if (ssoMode || ssoRequired) {
    return (
      <AuthLayout
        title="Sign in with SSO"
        description={
          ssoRequired
            ? "Your organization requires single sign-on. Continue with your organization's identity provider."
            : "Enter your work email, and we'll send you to your organization's identity provider."
        }
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          aria-label="Sign in with SSO"
          onSubmit={(event) => {
            event.preventDefault();
            void startSso({ email }, next);
          }}
        >
          <ErrorAlert message={error} />
          <FieldGroup>
            <TextField
              id="sso-email"
              label="Work email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </FieldGroup>
          <SubmitButton pending={pending}>Continue with SSO</SubmitButton>
        </form>
        <Button
          variant="ghost"
          className="w-full"
          onClick={() => {
            setSsoMode(false);
            setSsoRequired(false);
            setError(null);
          }}
        >
          Back to other ways to sign in
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Sign in to your account" description="Enter your email and password to sign in.">
      <form noValidate onSubmit={submit} className="flex flex-col gap-4" aria-label="Sign in">
        <ErrorAlert message={error} />
        <FieldGroup className="gap-4">
          <TextField
            id="sign-in-email"
            label="Email address"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <TextField
            id="sign-in-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </FieldGroup>
        <SubmitButton pending={pending}>Sign in</SubmitButton>
      </form>
      {props.providers && props.providers.length > 0 && (
        <div className="flex flex-col gap-3">
          <FieldSeparator>Or continue with</FieldSeparator>
          {props.providers.map((provider) => (
            <Button
              key={provider}
              variant="outline"
              className="w-full"
              disabled={pending}
              onClick={() => signInWith(provider)}
            >
              Continue with {PROVIDER_LABELS[provider]}
            </Button>
          ))}
        </div>
      )}
      <Button variant="outline" className="w-full" disabled={pending} onClick={() => setSsoMode(true)}>
        Sign in with SSO
      </Button>
      {props.children}
      <div className="text-muted-foreground flex flex-col gap-2 text-center text-sm">
        <TextLink href={paths.forgotPassword}>Forgot your password?</TextLink>
        <p>
          New here? <TextLink href={paths.signUp}>Create an account</TextLink>
        </p>
      </div>
    </AuthLayout>
  );
}
