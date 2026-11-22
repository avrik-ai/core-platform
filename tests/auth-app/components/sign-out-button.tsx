"use client";

import { Button } from "@avrik-ai/core-platform/ui";

/** The test app's sign-out control. A product's console shell provides its own. */
export function SignOutButton() {
  return (
    <Button
      variant="outline"
      onClick={async () => {
        await fetch("/api/auth/sign-out", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        window.location.assign("/sign-in");
      }}
    >
      Sign out
    </Button>
  );
}
