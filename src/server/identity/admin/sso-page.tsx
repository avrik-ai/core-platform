/**
 * The Admin page at /{org}/admin/security/sso, rendered on the server with the org, the license view and the features
 * that are on. The screen loads its data from the routes.
 */
import "server-only";

import { IdentityScreen } from "../../../platform/identity/identity-screen";
import type { ModuleAdminPageProps } from "../../console/types";
import type { ExtensionLicenseView } from "../../extensions/types";
import { settings } from "../services";

export default function SsoPage(props: ModuleAdminPageProps & { license: ExtensionLicenseView }) {
  return (
    <IdentityScreen
      sso={settings.sso}
      scim={settings.scim}
      canChange={props.license.canChange}
      orgSlug={props.context.org.slug}
    />
  );
}
