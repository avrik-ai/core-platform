import { notFound } from "next/navigation";

import { CreateOrgScreen } from "@avrik-ai/core-platform/platform";
import { orgCreationAllowed, requireSession } from "@avrik-ai/core-platform/server";

import { auth } from "../../../lib/auth";
import { directory } from "../../../lib/directory";

export const dynamic = "force-dynamic";

/** Creating an org from the console, only where the installation allows it (005 FR-022a). */
export default async function NewOrgPage() {
  await requireSession(auth, { returnTo: "/orgs/new" });
  if (!orgCreationAllowed(directory)) notFound();
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
      <CreateOrgScreen />
    </main>
  );
}
