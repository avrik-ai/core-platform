// @vitest-environment node
/**
 * Choosing sign-in methods: the default, the checks that refuse a choice in one line, and the environment settings a
 * console reads them from.
 */
import { describe, expect, it } from "vitest";

import { resolveSignIn, SignInConfigError, signInFromEnvironment } from "../../../src/server/auth/sign-in-methods.ts";

const google = { clientId: "g", clientSecret: "gs" };
const github = { clientId: "h", clientSecret: "hs" };

describe("choosing sign-in methods", () => {
  it("defaults to email and every configured provider, as before", () => {
    expect(resolveSignIn(undefined, {}).methods).toEqual(["email"]);
    expect(resolveSignIn(undefined, { github, google }).methods).toEqual(["email", "google", "github"]);
  });

  it("offers exactly the chosen methods, in a fixed order, and ignores other providers' credentials with a warning", () => {
    const warnings: string[] = [];
    const resolved = resolveSignIn({ methods: ["github", "email", "github"] }, { google, github }, (line) =>
      warnings.push(line),
    );
    expect(resolved.methods).toEqual(["email", "github"]);
    expect(resolved.socialProviders).toEqual({ github });
    expect(warnings).toEqual([expect.stringMatching(/credentials for google are set but google isn't a chosen/)]);
  });

  it("allows providers alone, with no email", () => {
    expect(resolveSignIn({ methods: ["google"] }, { google }).methods).toEqual(["google"]);
  });

  it("refuses no methods, an unknown one, and a chosen provider without credentials, each in one line", () => {
    const refusal = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        expect(error).toBeInstanceOf(SignInConfigError);
        expect((error as Error).message).not.toContain("\n");
        return (error as Error).message;
      }
      throw new Error("not refused");
    };
    expect(refusal(() => resolveSignIn({ methods: [] }, {}))).toMatch(/No sign-in method is on/);
    expect(refusal(() => resolveSignIn({ methods: ["email", "myspace" as never] }, {}))).toMatch(
      /"myspace" isn't a sign-in method/,
    );
    expect(refusal(() => resolveSignIn({ methods: ["email", "microsoft"] }, { google }))).toMatch(
      /microsoft is chosen, but its credentials aren't set/,
    );
  });
});

describe("sign-in settings from the environment", () => {
  it("reads the methods and each provider's credentials", () => {
    expect(
      signInFromEnvironment({
        CORE_PLATFORM_SIGN_IN_METHODS: " Email, microsoft ",
        CORE_PLATFORM_MICROSOFT_CLIENT_ID: "m",
        CORE_PLATFORM_MICROSOFT_CLIENT_SECRET: "ms",
        CORE_PLATFORM_MICROSOFT_TENANT_ID: "contoso",
      }),
    ).toEqual({
      signIn: { methods: ["email", "microsoft"] },
      socialProviders: { microsoft: { clientId: "m", clientSecret: "ms", tenantId: "contoso" } },
    });
  });

  it("leaves the choice to the default when no methods are set", () => {
    expect(
      signInFromEnvironment({ CORE_PLATFORM_GITHUB_CLIENT_ID: "h", CORE_PLATFORM_GITHUB_CLIENT_SECRET: "hs" }),
    ).toEqual({ signIn: {}, socialProviders: { github } });
  });

  it("reads Apple's and LinkedIn's settings, with Apple's key inline or as a file", () => {
    expect(
      signInFromEnvironment({
        CORE_PLATFORM_SIGN_IN_METHODS: "apple,linkedin",
        CORE_PLATFORM_APPLE_CLIENT_ID: "com.example.console",
        CORE_PLATFORM_APPLE_TEAM_ID: "ABCDE12345",
        CORE_PLATFORM_APPLE_KEY_ID: "KEY1234567",
        CORE_PLATFORM_APPLE_PRIVATE_KEY_FILE: "/run/secrets/AuthKey.p8",
        CORE_PLATFORM_LINKEDIN_CLIENT_ID: "l",
        CORE_PLATFORM_LINKEDIN_CLIENT_SECRET: "ls",
      }),
    ).toEqual({
      signIn: { methods: ["apple", "linkedin"] },
      socialProviders: {
        apple: {
          clientId: "com.example.console",
          teamId: "ABCDE12345",
          keyId: "KEY1234567",
          privateKeyFile: "/run/secrets/AuthKey.p8",
        },
        linkedin: { clientId: "l", clientSecret: "ls" },
      },
    });
    expect(() =>
      signInFromEnvironment({
        CORE_PLATFORM_SIGN_IN_METHODS: "apple",
        CORE_PLATFORM_APPLE_CLIENT_ID: "com.example.console",
        CORE_PLATFORM_APPLE_TEAM_ID: "ABCDE12345",
        CORE_PLATFORM_APPLE_KEY_ID: "KEY1234567",
      }),
    ).toThrow("Sign-in with apple needs CORE_PLATFORM_APPLE_PRIVATE_KEY or CORE_PLATFORM_APPLE_PRIVATE_KEY_FILE.");
  });

  it("names the missing setting of a chosen provider, or of one that's half set", () => {
    expect(() =>
      signInFromEnvironment({ CORE_PLATFORM_SIGN_IN_METHODS: "google", CORE_PLATFORM_GOOGLE_CLIENT_ID: "g" }),
    ).toThrow("Sign-in with google needs CORE_PLATFORM_GOOGLE_CLIENT_SECRET.");
    expect(() => signInFromEnvironment({ CORE_PLATFORM_SIGN_IN_METHODS: "email,github" })).toThrow(
      "Sign-in with github needs CORE_PLATFORM_GITHUB_CLIENT_ID.",
    );
    expect(() => signInFromEnvironment({ CORE_PLATFORM_GOOGLE_CLIENT_SECRET: "gs" })).toThrow(
      "Sign-in with google needs CORE_PLATFORM_GOOGLE_CLIENT_ID, or none of its settings.",
    );
  });
});
