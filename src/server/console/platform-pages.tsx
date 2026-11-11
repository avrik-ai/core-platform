/**
 * The platform's screens in the shell (feature 007, task T033, contracts/shell.md): each Settings and provided Admin
 * item mapped to its feature 003 to 006 screen, with the capabilities its controls need. The page's own action is
 * checked by resolveRequest before any of this renders; capabilities only hide or disable controls (Principle II).
 */
import "server-only";

import type { ReactNode } from "react";

import { AuditLogScreen } from "../../platform/audit/audit-log-screen";
import { AccessProvider } from "../../platform/authz/access-provider";
import { PermissionSetsScreen } from "../../platform/authz/permission-sets-screen";
import { RolesScreen } from "../../platform/authz/roles-screen";
import { EffectivePermissionsScreen, PolicySimulatorScreen } from "../../platform/authz/simulator-screens";
import { CloudAccountsScreen } from "../../platform/cloud/cloud-accounts-screen";
import { CloudSetupScreen } from "../../platform/cloud/cloud-setup-screen";
import { AppsScreen } from "../../platform/directory/apps-screen";
import { MembersScreen } from "../../platform/directory/members-screen";
import { OrgSettingsScreen } from "../../platform/directory/org-screens";
import {
  AccountSecurityScreen,
  MyAccessScreen,
  OrganizationScreen,
  PersonalTokensScreen,
  PreferencesScreen,
  ProfileScreen,
} from "../../platform/directory/settings-screens";
import { TeamsScreen } from "../../platform/directory/teams-screen";
import { ServiceAccountsScreen } from "../../platform/keys/service-accounts-screen";
import { LicenseScreen } from "../../platform/license/license-screen";
import { OrgTenantScreen } from "../../platform/security/org-tenant-screen";
import { SingleSignOnScreen } from "../../platform/security/single-sign-on-screen";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/index";
import type { Access } from "../authz/access";
import type { ConsoleInternals } from "./internals";

type OrgRef = { slug: string };

/** The person's own Settings screens: no Cedar check (constitution Principle II, a person's own records). */
export function settingsScreen(path: string): ReactNode {
  switch (path) {
    case "profile":
      return <ProfileScreen />;
    case "preferences":
      return <PreferencesScreen />;
    case "security":
      return <AccountSecurityScreen />;
    case "tokens":
      return <PersonalTokensScreen />;
    case "access":
      return <MyAccessScreen />;
    case "organization":
      return <OrganizationScreen />;
    default:
      return null;
  }
}

type AdminScreen = { capabilities: string[]; render(org: OrgRef, internals: ConsoleInternals): ReactNode };

/** Each provided Admin item's screen, keyed by its path under `/{org}/admin` (contracts/shell.md, "Admin menu"). */
export const ADMIN_SCREENS: Record<string, AdminScreen> = {
  general: {
    capabilities: ["platform:org:delete", "platform:role:grant-any"],
    render: (_org, internals) => <OrgSettingsScreen customization={internals.brand.orgCustomization === true} />,
  },
  // Feature 009: the screen asks the server, which authorizes platform:license:manage.
  "general/license": {
    capabilities: [],
    render: () => <LicenseScreen />,
  },
  "org/tenant": {
    capabilities: [],
    render: (org) => <OrgTenantScreen paths={{ general: `/${org.slug}/admin/general` }} />,
  },
  "security/sso": {
    capabilities: [],
    render: (org) => <SingleSignOnScreen paths={{ tenant: `/${org.slug}/admin/org/tenant` }} />,
  },
  "org/users": {
    capabilities: ["platform:user:manage", "platform:role:assign", "platform:team:read"],
    render: (org) => <MembersScreen paths={{ roles: `/${org.slug}/admin/security/roles` }} />,
  },
  "org/teams": {
    capabilities: ["platform:team:manage", "platform:role:assign", "platform:user:read"],
    render: () => <TeamsScreen />,
  },
  "org/apps": {
    capabilities: ["platform:app:create"],
    render: (org) => <AppsScreen paths={{ appSettings: `/${org.slug}/{slug}/settings` }} />,
  },
  "security/roles": {
    capabilities: ["platform:role:read", "platform:role:manage", "platform:role:assign", "platform:policy:read"],
    render: () => <RolesScreen />,
  },
  "security/policies": {
    capabilities: ["platform:policy:read", "platform:policy:manage", "platform:guardrail:exempt"],
    render: () => <PermissionSetsScreen />,
  },
  "security/simulator": {
    capabilities: ["platform:policy:read"],
    render: () => (
      <Tabs defaultValue="simulator">
        <TabsList>
          <TabsTrigger value="simulator">Simulator</TabsTrigger>
          <TabsTrigger value="effective">Effective permissions</TabsTrigger>
        </TabsList>
        <TabsContent value="simulator" className="pt-4">
          <PolicySimulatorScreen />
        </TabsContent>
        <TabsContent value="effective" className="pt-4">
          <EffectivePermissionsScreen />
        </TabsContent>
      </Tabs>
    ),
  },
  // Feature 008's screen asks the server which service accounts the person manages, the org's or their Apps'.
  "org/service-accounts": { capabilities: [], render: () => <ServiceAccountsScreen /> },
  // So does the audit log: the org's records, or only the reader's Apps'.
  "security/audit": { capabilities: [], render: () => <AuditLogScreen /> },
  // Feature 006's screens ask the server what the person may manage, so they need no capabilities here.
  "cloud/accounts": {
    capabilities: [],
    render: (org) => <CloudAccountsScreen setupHref={`/${org.slug}/admin/cloud/setup`} />,
  },
  "cloud/setup": {
    capabilities: [],
    render: (org) => <CloudSetupScreen accountsHref={`/${org.slug}/admin/cloud/accounts`} />,
  },
};

export async function adminScreen(
  internals: ConsoleInternals,
  access: Access,
  org: OrgRef,
  path: string,
): Promise<ReactNode> {
  const screen = ADMIN_SCREENS[path];
  if (!screen) return null;
  const capabilities = await access.capabilities(screen.capabilities, { type: "platform::Org" });
  return <AccessProvider capabilities={capabilities}>{screen.render(org, internals)}</AccessProvider>;
}
