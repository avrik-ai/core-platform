/**
 * The extension's id, actions and audit actions. Apart from extension.ts, which adds the routes, providers and pages, so
 * a command can declare the extension without loading them.
 */
import "server-only";

import type { ExtensionAuthorization } from "../extensions/types";

/** Also the prefix of `managed_by` for the people and teams SCIM manages: `identity:<token id>`. */
export const EXTENSION_ID = "identity";
export const VERSION = "1.0.0";

/** The sign-in providers' ids. A sign-in requirement names `sso`. */
export const SSO_PROVIDER = "sso";
export const SCIM_PROVIDER = "scim";

/**
 * Changing and removing these settings are org-level changes, which only Org Admin and Org Owner make; Security Admin
 * and Auditor read them. Where a product licenses the feature, `remove` keeps working without a license.
 */
export const AUTHORIZATION: ExtensionAuthorization = {
  actions: {
    "platform:sso:read": {
      label: "View single sign-on",
      description: "See SSO connections, email domains and SCIM tokens.",
      resourceType: "Org",
      level: "read",
      use: "read",
      roles: ["security-admin", "auditor"],
    },
    "platform:sso:remove": {
      label: "Remove single sign-on settings",
      description: "Remove SSO connections, email domains and SCIM tokens, and stop requiring single sign-on.",
      resourceType: "Org",
      level: "admin",
      use: "remove",
    },
    "platform:sso:manage": {
      label: "Manage single sign-on",
      description: "Add and change SSO connections, email domains and SCIM tokens, and require single sign-on.",
      resourceType: "Org",
      level: "admin",
      use: "change",
    },
  },
  auditActions: {
    "platform:sso:domain-added": "Email domain added",
    "platform:sso:domain-verified": "Email domain verified",
    "platform:sso:domain-removed": "Email domain removed",
    "platform:sso:required-changed": "Single sign-on requirement changed",
    "platform:sso:provider-added": "SSO connection added",
    "platform:sso:provider-updated": "SSO connection changed",
    "platform:sso:provider-removed": "SSO connection removed",
    "platform:scim:token-created": "SCIM token created",
    "platform:scim:token-replaced": "SCIM token replaced",
    "platform:scim:token-revoked": "SCIM token revoked",
    "platform:scim:user-provisioned": "Person provisioned by SCIM",
    "platform:scim:user-deactivated": "Person deactivated by SCIM",
    "platform:scim:group-synced": "Team synced by SCIM",
  },
};
