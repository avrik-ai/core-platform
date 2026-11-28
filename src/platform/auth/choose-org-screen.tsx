"use client";

import { useCallback, useEffect, useState } from "react";

import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "../../ui/index";
import { AuthLayout } from "./auth-layout";
import { type AuthScreenProps, errorMessage, safePath, screenPaths, searchParam } from "./client";
import { ErrorAlert, OrgUnavailableNotice } from "./form-parts";
import { NoOrgMessage } from "./no-org-screen";
import { webAddress } from "./safe-path";

type Org = { id: string; name: string; slug: string; current: boolean };

/** The person's orgs. Choosing one makes it the current org, without signing in again (FR-011). */
export function ChooseOrgScreen(props: AuthScreenProps) {
  const paths = screenPaths(props);
  const basePath = props.authBasePath ?? "/api/auth";
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadFailed(false);
    setOrgs(null);
    try {
      const response = await fetch(`${basePath}/core-platform/orgs`, { credentials: "same-origin" });
      if (response.status === 401) {
        window.location.assign(paths.signIn);
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      setOrgs(((await response.json()) as { orgs: Org[] }).orgs);
    } catch {
      setLoadFailed(true);
    }
  }, [basePath, paths.signIn]);

  useEffect(() => {
    void load();
  }, [load]);

  async function choose(org: Org) {
    setChoosing(org.id);
    setError(null);
    setSsoUrl(null);
    const response = await fetch(`${basePath}/core-platform/switch-org`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId: org.id }),
    });
    if (response.ok) {
      window.location.assign(safePath(searchParam("callbackURL"), props.afterSignInPath ?? "/"));
      return;
    }
    const body = (await response.json().catch(() => ({}))) as { code?: string; ssoUrl?: string | null };
    setChoosing(null);
    setError(errorMessage({ ...body, status: response.status }));
    setSsoUrl(body.code === "SSO_REQUIRED" ? (webAddress(body.ssoUrl) ?? null) : null);
    if (response.status === 404) void load();
  }

  if (loadFailed) {
    return (
      <AuthLayout title="Choose an organization">
        <ErrorAlert message="Your organizations couldn't be loaded." />
        <Button variant="outline" className="w-full" onClick={() => void load()}>
          Try again
        </Button>
      </AuthLayout>
    );
  }

  if (orgs === null) return <AuthLayout title="Choose an organization" />;

  if (orgs.length === 0) return <NoOrgMessage {...props} />;

  return (
    <AuthLayout title="Choose an organization" description="You can switch at any time.">
      <OrgUnavailableNotice />
      <ErrorAlert message={error} />
      {ssoUrl && (
        <Button className="w-full" onClick={() => window.location.assign(ssoUrl)}>
          Continue with SSO
        </Button>
      )}
      <ItemGroup className="gap-2" aria-label="Your organizations">
        {orgs.map((org) => (
          <Item key={org.id} role="listitem" variant="outline" size="sm">
            <ItemContent>
              <ItemTitle>{org.name}</ItemTitle>
              <ItemDescription>{org.current ? "Current organization" : org.slug}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="sm"
                variant={org.current ? "secondary" : "default"}
                disabled={choosing !== null}
                aria-busy={choosing === org.id}
                aria-label={`Choose ${org.name}`}
                onClick={() => void choose(org)}
              >
                {org.current ? "Continue" : "Choose"}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </AuthLayout>
  );
}
