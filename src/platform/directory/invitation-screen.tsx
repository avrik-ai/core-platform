"use client";

/**
 * The invitation link's screen (005 US1, FR-004): what the invitation is for; sign in or create an account with the
 * invited address; then accept. Accepting is authorized by the link and the verified address (constitution Principle
 * II v1.4.0), and the server checks both again.
 */
import { useEffect, useState } from "react";

import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../../ui/index";
import { authClient } from "../auth/client";
import { useLoad } from "../authz/api";
import { type DirectoryScreenProps, messagesOf, useDirectoryApi } from "./api";
import { LoadError, Loading, Problems } from "./parts";

type Invitation =
  | { status: "invalid" }
  | { status: "pending"; orgName: string; inviterName: string | null; email: string; requiresSso: boolean };

export type InvitationScreenProps = DirectoryScreenProps & {
  token: string;
  /** Where the product mounts auth.handler. Defaults to "/api/auth". */
  authBasePath?: string;
  /**
   * Whether email and password sign-in is on: what getSignInMethods(auth) says. Off, there's no "Create an account":
   * signing in with a provider that verifies the invited address creates it.
   */
  passwordSignIn?: boolean;
};

export function InvitationScreen(props: InvitationScreenProps) {
  const api = useDirectoryApi(props.apiBase);
  const invitation = useLoad(() => api<Invitation>(`/invitations/${encodeURIComponent(props.token)}`), [props.token]);
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const client = authClient(props.authBasePath);

  useEffect(() => {
    void client.getSession().then(({ data }) => setEmail(data?.user?.email ?? null));
  }, [client]);

  if (invitation.status === "loading" || email === undefined) return <Loading label="Opening the invitation" />;
  if (invitation.status === "error") return <LoadError message={invitation.error ?? ""} onRetry={invitation.reload} />;
  const data = invitation.data;

  if (!data || data.status === "invalid") {
    return (
      <Card className="mx-auto w-full max-w-md">
        <CardHeader>
          <CardTitle>This invitation isn't valid</CardTitle>
          <CardDescription>
            It may have been used, revoked, replaced by a newer one, or it expired. Ask the person who invited you to
            send a new one.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const here = typeof window === "undefined" ? "" : window.location.pathname;
  const params = (extra: Record<string, string>) =>
    new URLSearchParams({ callbackURL: here, email: data.email, ...extra }).toString();
  const matches = email !== null && email.trim().toLowerCase() === data.email.trim().toLowerCase();

  async function accept() {
    setPending(true);
    setProblems([]);
    try {
      await api(`/invitations/${encodeURIComponent(props.token)}/accept`, { method: "POST", json: {} });
      window.location.assign(props.paths?.home ?? "/");
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }

  return (
    <Card className="mx-auto w-full max-w-md">
      <CardHeader>
        <CardTitle>Join {data.orgName}</CardTitle>
        <CardDescription>
          {data.inviterName ? `${data.inviterName} invited` : "You've been invited:"} {data.email}
          {data.requiresSso ? ". This org signs in through its identity provider." : "."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <Problems title="You couldn't join yet" items={problems} />
        {email === null ? <p>Sign in with {data.email}, or create an account for it, to accept.</p> : null}
        {email !== null && !matches ? (
          <p>
            You're signed in as {email}, but this invitation is for {data.email}. Sign out, then sign in with that
            address.
          </p>
        ) : null}
        {matches ? <p>You're signed in as {email}.</p> : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {email === null ? (
          <>
            <Button asChild>
              <a href={`${props.paths?.signIn ?? "/sign-in"}?${params({})}`}>Sign in</a>
            </Button>
            {data.requiresSso || props.passwordSignIn === false ? null : (
              <Button asChild variant="outline">
                <a href={`${props.paths?.signUp ?? "/sign-up"}?${params({ invitation: props.token })}`}>
                  Create an account
                </a>
              </Button>
            )}
          </>
        ) : null}
        {email !== null && !matches ? (
          <Button
            variant="outline"
            onClick={async () => {
              await client.signOut();
              setEmail(null);
            }}
          >
            Sign out
          </Button>
        ) : null}
        {matches ? (
          <Button onClick={() => void accept()} disabled={pending}>
            Accept and join {data.orgName}
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}
