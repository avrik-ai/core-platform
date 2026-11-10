"use client";

import { type FormEvent, useEffect, useState } from "react";

import { Button, FieldGroup } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, authClient, errorMessage, screenPaths, searchParam } from "./client";
import { ErrorAlert, SubmitButton, SuccessAlert, TextField } from "./form-parts";

/**
 * Where verification links land (FR-001). It shows the result of following a link, or lets people ask for a new one.
 */
export function VerifyEmailScreen(props: AuthScreenProps) {
  const paths = screenPaths(props);
  const [status, setStatus] = useState<"loading" | "verified" | "failed" | "resend">("loading");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const failure = searchParam("error");
    setEmail(searchParam("email") ?? "");
    if (failure) {
      setLinkError(errorMessage({ code: failure }));
      setStatus("failed");
    } else setStatus(searchParam("verified") ? "verified" : "resend");
  }, []);

  async function resend(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error: failure } = await authClient(props.authBasePath).sendVerificationEmail({
      email,
      callbackURL: `${paths.verifyEmail}?verified=1`,
    });
    setPending(false);
    if (failure) setError(errorMessage(failure));
    else setSent(true);
  }

  if (status === "loading") return <AuthLayout title="Verifying your email" />;

  if (status === "verified") {
    return (
      <AuthLayout title="Email verified">
        <SuccessAlert title="Your email address is verified">You're signed in.</SuccessAlert>
        <Button className="w-full" onClick={() => window.location.assign(props.afterSignInPath ?? "/")}>
          Continue
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={status === "failed" ? "This link didn't work" : "Verify your email"}
      description="Enter your email address and we'll send you a new link."
    >
      <ErrorAlert message={linkError} />
      {sent ? (
        <SuccessAlert title="Check your inbox">
          If {email} needs verifying, a new link is on its way. It expires in 1 hour.
        </SuccessAlert>
      ) : (
        <form noValidate onSubmit={resend} className="flex flex-col gap-4" aria-label="Send a new verification link">
          <ErrorAlert message={error} />
          <FieldGroup>
            <TextField
              id="verify-email"
              label="Email address"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </FieldGroup>
          <SubmitButton pending={pending}>Send a new link</SubmitButton>
        </form>
      )}
    </AuthLayout>
  );
}
