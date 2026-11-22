import { requireSession } from "@avrik-ai/core-platform/server";

import { auth } from "../../lib/auth";

export const dynamic = "force-dynamic";

/** A page that needs a current org: people without one go to the choose-org or no-org screen. */
export default async function OrgPage() {
  const identity = await requireSession(auth, { requireOrg: true, returnTo: "/org" });
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-2 p-10">
      <h1 className="text-2xl font-medium">Current org</h1>
      <p data-testid="current-org">{identity.orgId}</p>
    </main>
  );
}
