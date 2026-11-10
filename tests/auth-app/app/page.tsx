import { requireSession } from "@avrik/core-platform/server";

import { SignOutButton } from "../components/sign-out-button";
import { auth } from "../lib/auth";

export const dynamic = "force-dynamic";

/** A protected page: it redirects to sign-in without a session, and shows who is signed in. */
export default async function HomePage() {
  const identity = await requireSession(auth, { returnTo: "/" });
  const name = identity.principal.type === "user" ? identity.principal.email : identity.principal.name;
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-2 p-10">
      <h1 className="text-2xl font-medium">Signed in</h1>
      <p data-testid="identity">{name}</p>
      <p data-testid="current-org">{identity.orgId ?? "No org"}</p>
      <div>
        <SignOutButton />
      </div>
    </main>
  );
}
