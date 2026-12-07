/** Single sign-on and SCIM's switches from the environment: on unless turned off, and a typo stops the console. */
import { describe, expect, it } from "vitest";

import { identityProvidersFromEnvironment } from "../../../src/server/identity/options.ts";

describe("identityProvidersFromEnvironment", () => {
  it("has both on without settings, or with empty ones", () => {
    const both = { sso: true, scim: true, trustedOrigins: [] };
    expect(identityProvidersFromEnvironment({})).toEqual(both);
    expect(identityProvidersFromEnvironment({ CORE_PLATFORM_SSO: "", CORE_PLATFORM_SCIM: " " })).toEqual(both);
  });

  it.each([
    ["off", false],
    ["OFF", false],
    ["false", false],
    ["on", true],
    ["true", true],
  ])("reads %s", (value, expected) => {
    expect(identityProvidersFromEnvironment({ CORE_PLATFORM_SSO: value })).toMatchObject({ sso: expected, scim: true });
    expect(identityProvidersFromEnvironment({ CORE_PLATFORM_SCIM: value })).toMatchObject({
      sso: true,
      scim: expected,
    });
  });

  it("refuses any other value, naming the setting", () => {
    expect(() => identityProvidersFromEnvironment({ CORE_PLATFORM_SSO: "disabled" })).toThrow(
      /CORE_PLATFORM_SSO must be/,
    );
    expect(() => identityProvidersFromEnvironment({ CORE_PLATFORM_SCIM: "0ff" })).toThrow(/CORE_PLATFORM_SCIM must be/);
  });

  it("reads trusted origins, and refuses anything that isn't one", () => {
    const read = (value: string) =>
      identityProvidersFromEnvironment({ CORE_PLATFORM_SSO_TRUSTED_ORIGINS: value }).trustedOrigins;
    expect(read("https://idp.corp.internal, http://localhost:4100/")).toEqual([
      "https://idp.corp.internal",
      "http://localhost:4100",
    ]);
    for (const value of ["idp.corp.internal", "https://idp.example.com/realms/a", "javascript:alert(1)", "*"]) {
      expect(() => read(value), value).toThrow(/CORE_PLATFORM_SSO_TRUSTED_ORIGINS takes origins/);
    }
  });
});
