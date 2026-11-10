"use client";

import { type FormEvent, useEffect, useState } from "react";

import { FieldGroup } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, authClient, errorMessage, screenPaths, searchParam } from "./client";
import { ErrorAlert, SubmitButton, SuccessAlert, TextField, TextLink } from "./form-parts";

/** Sets a new password from a reset link (FR-002). Other sessions end when it changes. */
export function ResetPasswordScreen(props: AuthScreenProps) {
  const paths = screenPaths(props);
  const [token, setToken] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setToken(searchParam("token"));
    const failure = searchParam("error");
    if (failure || !searchParam("token")) setLinkError(errorMessage({ code: failure ?? "INVALID_TOKEN" }));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).resetPassword({
      newPassword: password,
      token: token ?? "",
    });
    setPending(false);
    if (failure) setError(errorMessage(failure));
    else setDone(true);
  }

  if (linkError) {
    return (
      <AuthLayout title="This link didn't work">
        <ErrorAlert message={linkError} />
        <p className="text-muted-foreground text-center text-sm">
          <TextLink href={paths.forgotPassword}>Ask for a new link</TextLink>
        </p>
      </AuthLayout>
    );
  }

  if (done) {
    return (
      <AuthLayout title="Password changed">
        <SuccessAlert title="Your password is changed">You've been signed out everywhere else.</SuccessAlert>
        <p className="text-muted-foreground text-center text-sm">
          <TextLink href={paths.signIn}>Sign in with your new password</TextLink>
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password" description="At least 12 characters. A few unrelated words works well.">
      <form noValidate onSubmit={submit} className="flex flex-col gap-4" aria-label="Choose a new password">
        <ErrorAlert message={error} />
        <FieldGroup className="gap-4">
          <TextField
            id="reset-password"
            label="New password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <TextField
            id="reset-confirm"
            label="Confirm the new password"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </FieldGroup>
        <SubmitButton pending={pending || token === null}>Change password</SubmitButton>
      </form>
    </AuthLayout>
  );
}
