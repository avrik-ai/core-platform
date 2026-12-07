/**
 * Single sign-on and SCIM provisioning as an extension (docs/identity-providers.md): one `defineExtension` call with the
 * providers, routes and Admin pages of the features that are on. A console that doesn't include it has none of them,
 * and loads neither `@better-auth/sso` nor `@better-auth/scim`.
 */
import "server-only";

import {
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimSubjects,
  scimUsers,
} from "../../db/schema/scim";
import { ssoProviders } from "../../db/schema/sso";
import { defineExtension } from "../extensions/define-extension";
import type { Extension } from "../extensions/types";
import { unlicensedView } from "./admin/unlicensed";
import { AUTHORIZATION, EXTENSION_ID, VERSION } from "./declaration";
import type { IdentityProvidersOptions } from "./options";
import { domainRoutes } from "./routes/domains";
import { scimRoutes } from "./routes/scim";
import { ssoRoutes } from "./routes/sso";
import { scimProvider } from "./scim/plugin";
import { connectServices, settings } from "./services";
import { ssoProvider } from "./sso/provider";

/** Better Auth's models for the SCIM plugin. */
const SCIM_MODELS = {
  scimConnectionBinding: scimConnectionBindings,
  scimSubject: scimSubjects,
  scimUser: scimUsers,
  scimGroup: scimGroups,
  scimGroupMember: scimGroupMembers,
  scimProjectionGrant: scimProjectionGrants,
  scimIdentityTombstone: scimIdentityTombstones,
};

/** What the Admin menu calls the page, by the features that are on. */
function pageLabel(sso: boolean, scim: boolean): string {
  if (sso && scim) return "Single sign-on and SCIM";
  return sso ? "Single sign-on" : "SCIM provisioning";
}

/**
 * Single sign-on and SCIM provisioning, for a console's `extensions`:
 *
 * ```ts
 * createConsole({ extensions: [...identityProviders(identityProvidersFromEnvironment())], ... });
 * ```
 *
 * Each feature can be turned off. One that's off has no sign-in option, routes, Admin page or Better Auth endpoints;
 * what orgs set up for it stays in the database. With both off, the list is empty. A process has one console, so call
 * it once.
 */
export function identityProviders(options: IdentityProvidersOptions = {}): Extension[] {
  const { sso = true, scim = true } = options;
  settings.sso = sso;
  settings.scim = scim;
  settings.trustedOrigins = [...(options.trustedOrigins ?? [])];
  settings.resolveTxt = options.resolveTxt;
  if (!sso && !scim) return [];
  return [
    defineExtension({
      id: EXTENSION_ID,
      version: VERSION,
      ...(options.licensing ? { licensing: options.licensing } : {}),
      authorization: AUTHORIZATION,
      signIn: { providers: [...(sso ? [ssoProvider] : []), ...(scim ? [scimProvider] : [])] },
      routes: [...domainRoutes({ sso }), ...(sso ? ssoRoutes : []), ...(scim ? scimRoutes : [])],
      authSchema: { ...(sso ? { ssoProvider: ssoProviders } : {}), ...(scim ? SCIM_MODELS : {}) },
      admin: [
        {
          group: "security",
          path: "sso",
          label: pageLabel(sso, scim),
          action: "platform:sso:read",
          unlicensed: unlicensedView,
          load: () => import("./admin/sso-page"),
        },
        {
          group: "organization",
          path: "domains",
          label: "Domains",
          action: "platform:sso:read",
          unlicensed: unlicensedView,
          load: () => import("./admin/domains-page"),
        },
      ],
      connect: connectServices,
    }),
  ];
}
