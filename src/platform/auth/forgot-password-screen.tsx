"use client";

import { type FormEvent, useState } from "react";

import { FieldGroup } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, authClient, errorMessage, screenPaths } from "./client";
import { ErrorAlert, SubmitButton, SuccessAlert, TextField, TextLink } from "./form-parts";

/** Asks for a reset link (FR-002). It says the same thing whether or not the account exists (FR-005). */
export function ForgotPasswordScreen(props: AuthScreenProps) {
  const paths = screenPaths(props);
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).requestPasswordReset({
      email,
      redirectTo: paths.resetPassword,
    });
    setPending(false);
    if (failure) setError(errorMessage(failure));
    else setSent(true);
  }

  return (
    <AuthLayout title="Reset your password" description="We'll email you a link to choose a new password.">
      {sent ? (
        <SuccessAlert title="Check your inbox">
          If an account uses {email}, we've sent it a reset link. The link works once and expires in 1 hour.
        </SuccessAlert>
      ) : (
        <form noValidate onSubmit={submit} className="flex flex-col gap-4" aria-label="Reset your password">
          <ErrorAlert message={error} />
          <FieldGroup>
            <TextField
              id="forgot-email"
              label="Email address"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </FieldGroup>
          <SubmitButton pending={pending}>Send reset link</SubmitButton>
        </form>
      )}
      <p className="text-muted-foreground text-center text-sm">
        <TextLink href={paths.signIn}>Back to sign in</TextLink>
      </p>
    </AuthLayout>
  );
}
