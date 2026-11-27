/** The sign-in screen offers only the methods that are on: the password form with email, and each provider's button. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SignInScreen } from "../../../src/platform/auth/sign-in-screen";

describe("SignInScreen", () => {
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
