/**
 * Feature 009's HTTP routes (contracts/http.md), on feature 003's apiHandler, with 007's conventions: a session in the
 * current org, `x-core-platform-org` with `409 org-changed`, cross-site requests refused, `Cache-Control: no-store`,
 * and not found when the caller lacks `platform:license:manage`. Each route calls the server function of the same
 * name, which authorizes it.
 */
import "server-only";

import { readJson } from "../authz/routes";
import { json, noContent, orgRoute } from "../directory/route-helpers";
import type { LicensingInternals } from "./internals";
import { addLicenseKey, licenseView, removeLicenseKey } from "./keys-store";
import { assignSeat, releaseSeat } from "./seats";

export function registerRoutes(internals: LicensingInternals) {
  const route = (method: string, path: string, handler: Parameters<typeof orgRoute>[3]) =>
    orgRoute(internals.directory, method, path, handler);
  internals.routes.push(
    route("GET", "/license", async ({ access }) => json(await licenseView(access))),
    route("PUT", "/license", async ({ access, request }) => {
      const body = await readJson(request);
      return json(await addLicenseKey(access, { key: typeof body.key === "string" ? body.key : "" }));
    }),
    route("DELETE", "/license", async ({ access }) => {
      await removeLicenseKey(access);
      return noContent();
    }),
    route("PUT", "/license/modules/:module/seats/:user", async ({ access, params }) => {
      await assignSeat(access, { moduleId: params.module ?? "", userId: params.user ?? "" });
      return noContent();
    }),
    route("DELETE", "/license/modules/:module/seats/:user", async ({ access, params }) => {
      await releaseSeat(access, { moduleId: params.module ?? "", userId: params.user ?? "" });
      return noContent();
    }),
  );
}
