/**
 * Module declarations: the authorization part of a module (specs/004-authorization/contracts/server-authz.md,
 * research R6, R7 and R13). A module declares its resource types, actions, groups and any extra built-in roles once;
 * the platform combines every declaration into one definition.
 */
import "server-only";

export type AttributeDeclaration = {
  label: string;
  description?: string;
  /** Offered as choices in the builder; free text when absent. */
  values?: { value: string; label: string }[];
  /**
   * Every resource of the type has this attribute, so every check must pass it. A check that leaves it out is denied,
   * in the console and in backends: otherwise a Deny rule that tests it, such as "where Environment is Production",
   * wouldn't apply to that check. Default false.
   */
  required?: boolean;
};

export type ResourceTypeDeclaration = {
  /** "Data source" */
  label: string;
  description: string;
  /** Where resources live. Default "app". */
  scope?: "app" | "org-or-app";
  /** What conditions may test (FR-005). */
  attributes?: Record<string, AttributeDeclaration>;
  /** Whether "tag is" conditions are offered. Default true. */
  tags?: boolean;
};

export type ActionLevel = "read" | "write" | "admin" | "owner";

export type ActionDeclaration = {
  /** "Delete data sources" */
  label: string;
  description: string;
  /** A key of resourceTypes. Platform actions may name both Org and App. */
  resourceType: string | string[];
  /** Builds the Viewer, Editor, Admin and Owner roles (research R7). */
  level: ActionLevel;
};

export type BuiltInRoleDeclaration = {
  label: string;
  description: string;
  /** Actions or groups. */
  actions: string[];
  /** "app" (whole org or one App, the default), "org" (whole org only) or "app_only" (one App only). */
  scope?: "app" | "org" | "app_only";
  /** Everything in the org, except these actions. Platform roles only. */
  allExcept?: string[];
};

/** A resource a check is about (contracts/server-authz.md). */
export type ResourceRef =
  | { type: "platform::Org" }
  | { type: "platform::App"; id: string }
  | {
      /** "<module>::<Type>", such as "insights::DataSource". */
      type: string;
      id: string;
      /** null only for "org-or-app" types. */
      appId: string | null;
      attributes?: Record<string, string>;
      tags?: Record<string, string>;
      /** A user id. */
      createdBy?: string | null;
    };

/** An event a module records in the audit log (feature 011, specs/011-module-audit-api/contracts/console-api.md). */
export type EventDeclaration = {
  /** "Query run": 1 to 100 characters, shown in the audit log. */
  label: string;
  /** 1 to 500 characters. */
  description: string;
  /** Keys of this module's resourceTypes. Omitted: the event is about no resource. */
  resourceType?: string | string[];
};

export type ModuleAuthorization = {
  /** Module id rule, such as "insights". */
  id: string;
  /** Semver, recorded in module_registry. */
  version: string;
  /** "Insights" */
  label: string;
  /** Keys in PascalCase, such as "DataSource". */
  resourceTypes: Record<string, ResourceTypeDeclaration>;
  /** Keys "<module>:<type>:<verb>", such as "insights:datasource:read". */
  actions: Record<string, ActionDeclaration>;
  groups?: Record<string, { label: string; description: string; actions: string[] }>;
  builtInRoles?: Record<string, BuiltInRoleDeclaration>;
  /**
   * Feature 011: the events the module records with `access.audit.record` and the Go and Python SDKs. Keys are named
   * like actions, "<module>:<noun>:<verb>", and can't repeat an action, group or other event.
   */
  events?: Record<string, EventDeclaration>;
  /** Optional: a real resource's location and attributes, for the simulator (research R17). */
  describeResource?: (input: { orgId: string; type: string; id: string }) => Promise<ResourceRef | null>;
  /**
   * Paid modules (feature 007, research R8): their actions are denied unless the org holds an unexpired entitlement.
   * defineModule() fills it from feature 005's AppModule.license.
   */
  license?: { required: true };
};

/** Declares a module's authorization part. It's checked when createCorePlatformAuthz combines declarations. */
export function defineModuleAuthorization(declaration: ModuleAuthorization): ModuleAuthorization {
  return declaration;
}

const org = "Org";
const app = "App";

/**
 * The platform's own actions (research R13, contracts/server-authz.md). Action names are contract (constitution
 * Principle V): adding one is minor, renaming or removing one is major.
 */
export const PLATFORM_AUTHORIZATION: ModuleAuthorization = {
  id: "platform",
  version: "1.0.0",
  label: "Platform",
  resourceTypes: {
    Org: { label: "Organization", description: "The org itself and its settings.", scope: "org-or-app", tags: false },
    App: { label: "App", description: "A workspace in the org.", tags: false },
  },
  actions: {
    "platform:settings:manage": {
      label: "Manage org settings",
      description: "Change the org's general settings.",
      resourceType: org,
      level: "admin",
    },
    "platform:license:manage": {
      label: "Manage the license",
      description: "Upload the license and enable licensed modules.",
      resourceType: org,
      level: "owner",
    },
    "platform:org:manage": {
      label: "Manage the org",
      description: "Change the org's tenant details and verified domains.",
      resourceType: org,
      level: "admin",
    },
    "platform:org:delete": {
      label: "Remove the org",
      description: "Remove or transfer the org.",
      resourceType: org,
      level: "owner",
    },
    "platform:user:read": {
      label: "View users",
      description: "See the org's users and invitations.",
      resourceType: org,
      level: "read",
    },
    "platform:user:manage": {
      label: "Manage users",
      description: "Invite, deactivate and remove users.",
      resourceType: org,
      level: "admin",
    },
    "platform:team:read": {
      label: "View teams",
      description: "See the org's teams and their members.",
      resourceType: org,
      level: "read",
    },
    "platform:team:manage": {
      label: "Manage teams",
      description: "Create teams and change their members.",
      resourceType: org,
      level: "admin",
    },
    "platform:app:read": {
      label: "View Apps",
      description: "See an App and its settings.",
      resourceType: app,
      level: "read",
    },
    "platform:app:create": {
      label: "Create Apps",
      description: "Create new Apps in the org.",
      resourceType: org,
      level: "admin",
    },
    "platform:app:manage": {
      label: "Manage Apps",
      description: "Change an App's settings and modules.",
      resourceType: app,
      level: "admin",
    },
    "platform:member:manage": {
      label: "Manage App members",
      description: "Add and remove an App's members.",
      resourceType: app,
      level: "admin",
    },
    "platform:apikey:manage": {
      label: "Manage service accounts and keys",
      description: "Create service accounts and their API keys, for the whole org or for one App's service accounts.",
      // Feature 008: grantable per App, for the service accounts that belong to that App (research R2).
      resourceType: [org, app],
      level: "admin",
    },
    "platform:role:read": {
      label: "View roles",
      description: "See roles and who holds them.",
      resourceType: org,
      level: "read",
    },
    "platform:role:manage": {
      label: "Manage roles",
      description: "Create, change and remove custom roles.",
      resourceType: org,
      level: "admin",
    },
    "platform:role:assign": {
      label: "Assign roles",
      description: "Give and remove roles, for the whole org or an App.",
      resourceType: [org, app],
      level: "admin",
    },
    "platform:role:grant-any": {
      label: "Grant any access",
      description: "Grant access beyond what you hold yourself.",
      resourceType: org,
      level: "owner",
    },
    "platform:policy:read": {
      label: "View permissions",
      description: "See permission sets, guardrails, the simulator and effective permissions.",
      resourceType: org,
      level: "read",
    },
    "platform:policy:manage": {
      label: "Manage permissions",
      description: "Create, change, roll back and remove permission sets and guardrails.",
      resourceType: org,
      level: "admin",
    },
    "platform:guardrail:exempt": {
      label: "Change guardrail exemptions",
      description: "Choose which roles a guardrail doesn't apply to.",
      resourceType: org,
      level: "owner",
    },
    "platform:auth:manage": {
      label: "Manage authentication",
      description: "Change sign-in methods and session settings.",
      resourceType: org,
      level: "admin",
    },
    "platform:audit:read": {
      label: "View the audit log",
      description: "See authorization decisions and admin changes, for the whole org or for one App's records.",
      // Feature 008: grantable per App, limiting the reader to that App's records (research R2).
      resourceType: [org, app],
      level: "read",
    },
    "platform:cloudaccount:read": {
      label: "View cloud accounts",
      description: "See connected cloud accounts.",
      resourceType: [org, app],
      level: "read",
    },
    "platform:cloudaccount:manage": {
      label: "Manage cloud accounts",
      description: "Connect, test and disconnect cloud accounts.",
      resourceType: [org, app],
      level: "admin",
    },
  },
  builtInRoles: {
    "org-owner": {
      label: "Org Owner",
      description: "Everything in the org, including removing it and managing the license.",
      actions: [],
      allExcept: [],
      scope: "org",
    },
    "org-admin": {
      label: "Org Admin",
      description:
        "Everything in the org, the license included, except removing it, guardrail exemptions and granting beyond their own access.",
      actions: [],
      // Feature 013 (FR-019): org-level changes, the license included, are Org Admin's and Org Owner's.
      allExcept: ["platform:org:delete", "platform:guardrail:exempt", "platform:role:grant-any"],
      scope: "org",
    },
    "security-admin": {
      label: "Security Admin",
      description: "Roles, permissions, policies and the audit log.",
      actions: [
        "platform:role:read",
        "platform:role:manage",
        "platform:role:assign",
        "platform:policy:read",
        "platform:policy:manage",
        "platform:audit:read",
        "platform:user:read",
        "platform:team:read",
      ],
      scope: "org",
    },
    "user-admin": {
      label: "User Admin",
      description: "Users, teams and their role assignments.",
      actions: [
        "platform:user:read",
        "platform:user:manage",
        "platform:team:read",
        "platform:team:manage",
        "platform:role:read",
        "platform:role:assign",
      ],
      scope: "org",
    },
    "cloud-admin": {
      label: "Cloud Admin",
      description: "Cloud accounts and their connection setup.",
      actions: ["platform:cloudaccount:read", "platform:cloudaccount:manage", "platform:app:read"],
      scope: "org",
    },
    auditor: {
      label: "Auditor",
      description: "Read-only access to users, teams, Apps, roles, permissions, cloud accounts and the audit log.",
      actions: [
        "platform:user:read",
        "platform:team:read",
        "platform:app:read",
        "platform:role:read",
        "platform:policy:read",
        "platform:audit:read",
        "platform:cloudaccount:read",
      ],
      scope: "org",
    },
    "app-admin": {
      label: "App Admin",
      description:
        "One App's settings, members and role assignments, within the holder's own access (FR-020a), its cloud accounts, read-only, its service accounts and keys, and its audit log.",
      actions: [
        "platform:app:read",
        "platform:app:manage",
        "platform:member:manage",
        "platform:role:assign",
        // Read-only: App Admins see the cloud accounts available to their Apps (feature 006, FR-001a).
        "platform:cloudaccount:read",
        // Feature 008: the App's own service accounts and keys, and its audit records (FR-001b, FR-014a).
        "platform:apikey:manage",
        "platform:audit:read",
      ],
      scope: "app_only",
    },
  },
};
