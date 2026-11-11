/**
 * The reference console's development sign-in details and fixture people (feature 007, research R16). Plain data, so
 * end-to-end tests can import them. Documented in README.md and the quickstart; safe only because the seed that sets
 * them is refused outside development (constitution Principle VII).
 */
export const DEV_PASSWORD = "core-platform-dev";
export const DEV_EMAIL = "admin@example.com";

export const FIXTURE_PEOPLE = {
  notesViewerInSales: { email: "viewer@example.com", name: "Vera Viewer" },
  securityAdmin: { email: "security@example.com", name: "Sam Security" },
  userAdmin: { email: "useradmin@example.com", name: "Uma Useradmin" },
  noRoles: { email: "noroles@example.com", name: "Nico Noroles" },
  /** App Admin of Sales only: sees the Admin items allowed per App (feature 008, FR-038). */
  appAdminInSales: { email: "appadmin@example.com", name: "Abe Appadmin" },
  otherOrg: { email: "other@example.com", name: "Otto Other" },
} as const;

/** The person `--large` seeds with access to 1,000 Apps, for the palette timing (SC-006). Same password. */
export const LARGE_PERSON = { email: "large@example.com", name: "Lara Large", org: "large", apps: 1000 } as const;
