import { PersonalTokensScreen } from "@avrik-ai/core-platform/platform";

import { SettingsPage } from "../../../lib/settings-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <SettingsPage path="/settings/tokens" requireOrg>
      <PersonalTokensScreen />
    </SettingsPage>
  );
}
