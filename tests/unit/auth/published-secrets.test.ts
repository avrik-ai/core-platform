// @vitest-environment node
/** The auth secrets in core-platform's own compose files and examples are public: a real installation never runs on one. */
import { describe, expect, it } from "vitest";

import { publishedSecretProblem } from "../../../src/server/auth/published-secrets.ts";

describe("publishedSecretProblem", () => {
  const published = "compose-console-secret-for-development-only";

  it("refuses a published secret in production, unless it's said to be a demonstration", () => {
    expect(publishedSecretProblem(published, {})).toBeNull();
    expect(publishedSecretProblem(published, { NODE_ENV: "development" })).toBeNull();
    expect(publishedSecretProblem(published, { NODE_ENV: "production" })).toContain("published");
    expect(
      publishedSecretProblem(published, { NODE_ENV: "production", CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS: "1" }),
    ).toBeNull();
  });

  it("leaves every other secret alone", () => {
    expect(publishedSecretProblem("a-secret-of-this-installation-only-0123", { NODE_ENV: "production" })).toBeNull();
  });
});
