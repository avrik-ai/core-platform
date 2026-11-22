import { NoAccessScreen } from "@avrik-ai/core-platform/platform";
import { getAccess, homeFor, requireSession } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../components/console-header";
import { SignOutButton } from "../components/sign-out-button";
import { auth } from "../lib/auth";
import { authz } from "../lib/authz";

export const dynamic = "force-dynamic";

/**
 * A protected page: it redirects to sign-in without a session, and shows who is signed in. With a current org, it's
 * the console's home: where the person lands (005 FR-024), or "no access yet" (FR-025a).
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const identity = await requireSession(auth, { returnTo: "/" });
  const { notice } = await searchParams;
  const name = identity.principal.type === "user" ? identity.principal.email : identity.principal.name;
  const home = identity.orgId ? await homeFor(await getAccess(authz)) : null;
  return (
    <>
      {identity.orgId ? <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} /> : null}
      <main className="mx-auto flex max-w-xl flex-col gap-4 p-10">
        <h1 className="text-2xl font-medium">Signed in</h1>
        <p data-testid="identity">{name}</p>
        <p data-testid="current-org">{identity.orgId ?? "No org"}</p>
        {notice === "app-unavailable" ? (
          <p role="status" data-testid="notice">
            That App isn't available any more, or you no longer have access to it.
          </p>
        ) : null}
        {home?.kind === "app" ? (
          <a data-testid="home-app" className="underline-offset-4 hover:underline" href={`/demo/${home.appId}`}>
            Continue to your App
          </a>
        ) : null}
        {home?.kind === "no-access" ? <NoAccessScreen admins={home.admins} settingsHref="/settings/profile" /> : null}
        <div>
          <SignOutButton />
        </div>
      </main>
    </>
  );
}
