import { requireSession } from "@avrik/core-platform/server";

import { auth } from "../../../lib/auth";

export const dynamic = "force-dynamic";

/** A deep protected page, to check that people come back to it after signing in again. */
export default async function ProfilePage() {
  const identity = await requireSession(auth, { returnTo: "/settings/profile" });
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-2 p-10">
      <h1 className="text-2xl font-medium">Profile</h1>
      <p data-testid="identity">{identity.principal.type === "user" ? identity.principal.email : ""}</p>
    </main>
  );
}
