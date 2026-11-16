import { SignInScreen } from "@avrik/core-platform/platform";
import { getEnabledProviders, getSignInOptions } from "@avrik/core-platform/server";

import { auth } from "../../../lib/auth";

export default function Page() {
  return <SignInScreen providers={getEnabledProviders(auth)} signInOptions={getSignInOptions(auth)} />;
}
