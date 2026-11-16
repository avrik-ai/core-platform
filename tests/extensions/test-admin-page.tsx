/**
 * The test extension's Admin page (feature 012, task T057): it shows whether its feature is licensed and whether its
 * settings can be changed, as an enterprise page would before disabling its controls.
 */
import type { ExtensionLicenseView } from "../../src/server/extensions/types.ts";

export default function TestAdminPage(props: { license: ExtensionLicenseView }) {
  return (
    <section data-testid="test-extension-page">
      <h2 className="text-lg font-semibold">Test settings</h2>
      <p data-testid="test-extension-license">{props.license.canChange ? "can change" : "read-only"}</p>
    </section>
  );
}
