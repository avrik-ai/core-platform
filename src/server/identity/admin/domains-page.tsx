/** The Admin page at /{org}/admin/org/domains. The screen loads its data from the routes. */
import "server-only";

import { DomainsScreen } from "../../../platform/identity/domains-screen";
import type { ModuleAdminPageProps } from "../../console/types";
import type { ExtensionLicenseView } from "../../extensions/types";

export default function DomainsPage(props: ModuleAdminPageProps & { license: ExtensionLicenseView }) {
  return <DomainsScreen canChange={props.license.canChange} />;
}
