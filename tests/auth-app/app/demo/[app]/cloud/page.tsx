import { requireApp } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../../../../components/console-header";
import { DemoCloudDeploy } from "../../../../components/demo-cloud-deploy";
import { directory } from "../../../../lib/directory";

export const dynamic = "force-dynamic";

/** The demo module's page that deploys to a cloud account (006 US3, quickstart scenario 10). */
export default async function DemoCloudPage({ params }: { params: Promise<{ app: string }> }) {
  const { app } = await params;
  const { app: found } = await requireApp(directory, { app, returnTo: `/demo/${app}/cloud`, home: "/" });
  return (
    <>
      <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} />
      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
        <h1 className="text-xl font-semibold">Deploy to a cloud account</h1>
        <DemoCloudDeploy appId={found.id} />
      </main>
    </>
  );
}
