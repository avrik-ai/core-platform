import { AppSettingsScreen } from "@avrik-ai/core-platform/platform";

import { AdminPage } from "../../../../lib/admin-page";

export const dynamic = "force-dynamic";

/** An App's settings page, checked against the App itself (005 contracts/screens-cli.md). */
export default async function AppSettingsPage({ params }: { params: Promise<{ app: string }> }) {
  const { app } = await params;
  return (
    <AdminPage
      action="platform:app:read"
      at={{ type: "platform::App", id: app }}
      appId={app}
      capabilities={["platform:app:manage", "platform:member:manage", "platform:role:assign"]}
      returnTo={`/demo/${app}/settings`}
    >
      <AppSettingsScreen appId={app} paths={{ apps: "/admin/org/apps" }} />
    </AdminPage>
  );
}
