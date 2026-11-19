"use client";

/**
 * What a single-org installation serves before its one org exists (feature 013, research R2, contracts/ui.md): the
 * operator command that creates it and its first Org Owner. Modeled on the auth screens' empty states.
 */
import { AuthLayout } from "../auth/auth-layout";
import { SuccessAlert } from "../auth/form-parts";

export const SETUP_COMMAND = "core-platform org create --name <name> --slug <slug> --owner <email>";

export function SetupScreen() {
  return (
    <AuthLayout
      title="Set up this installation"
      description="This installation has no organization yet. An operator creates it with:"
    >
      {/* It scrolls on narrow screens, so it takes focus, for keyboard scrolling (WCAG 2.1.1). */}
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard.
        tabIndex={0}
        aria-label="The command to run"
        className="bg-muted text-foreground overflow-x-auto rounded-md border p-3 text-sm"
        data-testid="setup-command"
      >
        <pre>
          <code>{SETUP_COMMAND}</code>
        </pre>
      </section>
      <SuccessAlert title="Then sign in">
        The owner gets an invitation email, or signs in if they already have an account.
      </SuccessAlert>
    </AuthLayout>
  );
}
