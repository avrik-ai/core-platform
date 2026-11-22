export type PlatformScreen = {
  id: string;
  title: string;
  group: string;
  /** The planned console route, from the design doc's navigation table. */
  route: string;
  deliveredBy: string;
  status: "preview" | "unavailable";
  /** Where a preview can be viewed in the playground. */
  previewPath?: string;
};

const unavailable = (id: string, title: string, group: string, route: string, deliveredBy: string): PlatformScreen => ({
  id,
  title,
  group,
  route,
  deliveredBy,
  status: "unavailable",
});

/** Every planned platform screen (docs/architecture.md, "Modules and the console"), plus sign-in, sign-up and App settings. */
export const platformScreens: PlatformScreen[] = [
  {
    id: "sign-in",
    title: "Sign in",
    group: "Authentication",
    route: "/sign-in",
    deliveredBy: "003",
    status: "preview",
    previewPath: "/screens/sign-in",
  },
  unavailable("sign-up", "Sign up", "Authentication", "/sign-up", "003"),

  unavailable("profile", "Profile", "Settings", "/settings/profile", "005"),
  unavailable("preferences", "Preferences", "Settings", "/settings/preferences", "005"),
  unavailable("security", "Account security", "Settings", "/settings/security", "003"),
  unavailable("tokens", "Personal API tokens", "Settings", "/settings/tokens", "008"),
  unavailable("access", "My access", "Settings", "/settings/access", "004"),
  unavailable("organization", "Organization", "Settings", "/settings/organization", "005"),

  unavailable("general", "General", "Admin: General Settings", "/admin/general", "005"),
  unavailable("license", "License and modules", "Admin: General Settings", "/admin/general/license", "009"),

  unavailable("tenant", "Org tenant", "Admin: Organization", "/admin/org/tenant", "005"),
  {
    id: "users",
    title: "Users",
    group: "Admin: Organization",
    route: "/admin/org/users",
    deliveredBy: "005",
    status: "preview",
    previewPath: "/screens/users",
  },
  unavailable("teams", "Teams", "Admin: Organization", "/admin/org/teams", "005"),
  unavailable("apps", "Apps", "Admin: Organization", "/admin/org/apps", "005"),
  unavailable(
    "service-accounts",
    "Service accounts and API keys",
    "Admin: Organization",
    "/admin/org/service-accounts",
    "008",
  ),

  unavailable("roles", "Roles", "Admin: Security", "/admin/security/roles", "004"),
  unavailable("policies", "Policies", "Admin: Security", "/admin/security/policies", "004"),
  unavailable("simulator", "Policy simulator", "Admin: Security", "/admin/security/simulator", "004"),
  unavailable("sso", "Single sign-on and SCIM", "Admin: Security", "/admin/security/sso", "003"),
  unavailable("authentication", "Authentication", "Admin: Security", "/admin/security/authentication", "003"),
  {
    id: "audit-log",
    title: "Audit log",
    group: "Admin: Security",
    route: "/admin/security/audit",
    deliveredBy: "008",
    status: "preview",
    previewPath: "/screens/audit-log",
  },

  unavailable("cloud-accounts", "Cloud accounts", "Admin: Cloud Settings", "/admin/cloud/accounts", "006"),
  unavailable("cloud-setup", "Connection setup", "Admin: Cloud Settings", "/admin/cloud/setup", "006"),

  unavailable("app-settings", "App settings", "Apps", "/[org]/[app]/settings", "005"),
];

export const SCREEN_GROUPS = [...new Set(platformScreens.map((screen) => screen.group))];
