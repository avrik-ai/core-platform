import { OrgDeletionScreen } from "@avrik-ai/core-platform/platform";
import { requireSession } from "@avrik-ai/core-platform/server";

import { auth } from "../../../../lib/auth";
import "../../../../lib/directory";

export const dynamic = "force-dynamic";

/** Where an Org Owner reviews or cancels a scheduled deletion (005 FR-022c). The screen's route checks who they are. */
export default async function DeletionPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  await requireSession(auth, { returnTo: `/orgs/${org}/deletion` });
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
      <OrgDeletionScreen orgId={org} />
    </main>
  );
}
