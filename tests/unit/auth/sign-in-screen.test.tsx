/** The sign-in screen offers only the methods that are on: the password form with email, and each provider's button. */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SignInScreen } from "../../../src/platform/auth/sign-in-screen";

describe("SignInScreen", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  // A provider's address comes from settings an org's admin wrote, and ?sso= starts it without a click.
  it("follows a provider's web address, and never one that would run on this site", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, search: "?sso=acme", assign });
    const option = { label: "Continue with SSO", asks: "email" as const, path: "/sign-in/sso" };
    for (const [url, followed] of [
      ["javascript:alert(document.cookie)//", false],
      ["https://idp.example/authorize", true],
    ] as const) {
      assign.mockClear();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ url }), { status: 200 })),
      );
      const view = render(<SignInScreen signInOptions={[option]} />);
      if (followed) await waitFor(() => expect(assign).toHaveBeenCalledWith(url));
      else {
        await screen.findByText("Your organization's identity provider can't be reached. Try again later.");
        expect(assign).not.toHaveBeenCalled();
      }
      view.unmount();
    }
  });

  it("shows the password form, the providers and the password links with email on", () => {
    render(<SignInScreen providers={["google", "microsoft"]} />);
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Microsoft" })).toBeInTheDocument();
    expect(screen.getByText("Forgot your password?")).toBeInTheDocument();
  });

  it("shows only the providers with email off", () => {
    render(<SignInScreen providers={["github"]} passwordSignIn={false} />);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByText("Forgot your password?")).toBeNull();
    expect(screen.queryByText("Create an account")).toBeNull();
    expect(screen.getByText("Choose how to sign in.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
  });
});
