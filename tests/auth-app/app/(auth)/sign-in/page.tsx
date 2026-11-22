import { SignInScreen } from "@avrik-ai/core-platform/platform";
import { getEnabledProviders, getSignInOptions } from "@avrik-ai/core-platform/server";

import { auth } from "../../../lib/auth";

export default function Page() {
  return <SignInScreen providers={getEnabledProviders(auth)} signInOptions={getSignInOptions(auth)} />;
}
