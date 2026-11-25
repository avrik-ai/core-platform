"use client";

/**
 * What every page of an org serves while its records don't verify (docs/security.md): the org grants nothing until
 * the installation's operator repairs it. Modeled on the setup screen; it names the operator's commands, never what
 * failed.
 */
import { AuthLayout } from "../auth/auth-layout";

export const VERIFY_COMMAND = "core-platform trust verify";

export function LockedScreen(props: { orgName: string }) {
  return (
    <AuthLayout
      title={`${props.orgName} is locked`}
      description="Some of this organization's records were changed outside core-platform, so it grants no access until they're repaired. Contact your installation's operator."
    >
      <p className="text-muted-foreground text-sm">The operator sees what failed with:</p>
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard.
        tabIndex={0}
        aria-label="The command to run"
        className="bg-muted text-foreground overflow-x-auto rounded-md border p-3 text-sm"
        data-testid="locked-command"
      >
        <pre>
          <code>{VERIFY_COMMAND}</code>
        </pre>
      </section>
    </AuthLayout>
  );
}
