"use client";

import { type FormEvent, useEffect, useState } from "react";

import { FieldGroup } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, authClient, errorMessage, safePath, screenPaths, searchParam } from "./client";
import { ErrorAlert, SubmitButton, SuccessAlert, TextField, TextLink } from "./form-parts";

export type SignUpScreenProps = AuthScreenProps & {
  /** Whether the installation allows self sign-up. Off shows the invitation message without asking (FR-004). */
  selfSignUp?: boolean;
};

/** Sign-up with an email and password, followed by email verification (FR-001, FR-004). */
export function SignUpScreen(props: SignUpScreenProps) {
  const paths = screenPaths(props);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"form" | "sent" | "invitation-only">(
    props.selfSignUp === false ? "invitation-only" : "form",
  );
  // From an invitation link (feature 005, FR-004): the invited address, the invitation's token, which lets this
  // sign-up through when self sign-up is off, and where to come back after verifying.
  const [invitation, setInvitation] = useState<{ token: string; callbackURL: string | null } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the page loads.
  useEffect(() => {
    const invited = searchParam("email");
    if (invited) setEmail(invited);
    const token = searchParam("invitation");
    if (token) {
      setInvitation({ token, callbackURL: safePath(searchParam("callbackURL"), "") || null });
      setState((current) => (current === "invitation-only" ? "form" : current));
    }
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).signUp.email({
      name,
      email,
      password,
      callbackURL: invitation?.callbackURL ?? `${paths.verifyEmail}?verified=1`,
      ...(invitation ? { fetchOptions: { headers: { "x-core-platform-invitation": invitation.token } } } : {}),
    });
    setPending(false);
    if (failure?.code === "SIGN_UP_DISABLED") setState("invitation-only");
    else if (failure) setError(errorMessage(failure));
    else setState("sent");
  }

  if (state === "invitation-only") {
    return (
      <AuthLayout title="You need an invitation">
        <SuccessAlert title="Sign-up is by invitation">
          Ask your administrator to invite you. The invitation email has a link to set up your account.
        </SuccessAlert>
        <p className="text-muted-foreground text-center text-sm">
          Already have an account? <TextLink href={paths.signIn}>Sign in</TextLink>
        </p>
      </AuthLayout>
    );
  }

  if (state === "sent") {
    return (
      <AuthLayout title="Check your inbox">
        <SuccessAlert title="Verify your email address">
          If {email} can be used, we've sent it a link to finish setting up your account. The link expires in 1 hour.
        </SuccessAlert>
        <p className="text-muted-foreground text-center text-sm">
          No email?{" "}
          <TextLink href={`${paths.verifyEmail}?email=${encodeURIComponent(email)}`}>Send another link</TextLink>
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Create your account" description="Enter your details to get started.">
      <form noValidate onSubmit={submit} className="flex flex-col gap-4" aria-label="Create an account">
        <ErrorAlert message={error} />
        <FieldGroup className="gap-4">
          <TextField
            id="sign-up-name"
            label="Name"
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <TextField
            id="sign-up-email"
            label="Email address"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <TextField
            id="sign-up-password"
            label="Password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            aria-describedby="sign-up-password-hint"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p id="sign-up-password-hint" className="text-muted-foreground -mt-2 text-xs">
            At least 12 characters. A few unrelated words works well.
          </p>
        </FieldGroup>
        <SubmitButton pending={pending}>Create account</SubmitButton>
      </form>
      <p className="text-muted-foreground text-center text-sm">
        Already have an account? <TextLink href={paths.signIn}>Sign in</TextLink>
      </p>
    </AuthLayout>
  );
}
