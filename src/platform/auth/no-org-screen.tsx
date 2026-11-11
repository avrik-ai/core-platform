"use client";

import { Button } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, screenPaths } from "./client";
import { OrgUnavailableNotice, SuccessAlert } from "./form-parts";

/** Shared by NoOrgScreen and ChooseOrgScreen's empty state. */
export function NoOrgMessage(props: AuthScreenProps) {
  const paths = screenPaths(props);
  const basePath = props.authBasePath ?? "/api/auth";
  return (
    <AuthLayout title="You need an invitation">
      <OrgUnavailableNotice />
      <SuccessAlert title="You're not in an organization yet">
        Ask an administrator of your organization to invite you. You'll get an email when they do.
      </SuccessAlert>
      <Button
        variant="outline"
        className="w-full"
        onClick={async () => {
          await fetch(`${basePath}/sign-out`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: "{}",
          });
          window.location.assign(paths.signIn);
        }}
      >
        Sign out
      </Button>
    </AuthLayout>
  );
}

/** What a signed-in person with no org sees, and nothing else (FR-013). */
export function NoOrgScreen(props: AuthScreenProps) {
  return <NoOrgMessage {...props} />;
}
