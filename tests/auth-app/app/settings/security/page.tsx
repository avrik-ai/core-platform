import { AccountSecurityScreen } from "@avrik/core-platform/platform";

import { SettingsPage } from "../../../lib/settings-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <SettingsPage path="/settings/security">
      <AccountSecurityScreen />
    </SettingsPage>
  );
}
