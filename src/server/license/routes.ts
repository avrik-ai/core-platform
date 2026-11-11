/**
 * Feature 009's HTTP routes (contracts/http.md), on feature 003's apiHandler, with 007's conventions: a session in the
 * current org, `x-core-platform-org` with `409 org_changed`, cross-site requests refused, `Cache-Control: no-store`,
 * and not found when the caller lacks `platform:license:manage`. Each route calls the server function of the same
 * name, which authorizes it, and carries feature 008's description for the API document.
 */
import "server-only";

import type { ErrorCode } from "../api/errors";
import { json, noContent, orgRoute, readJson } from "../directory/route-helpers";
import { licenseKeyBody, licenseViewSchema, seatParams } from "./api-schemas";
import type { LicensingInternals } from "./internals";
import { addLicenseKey, licenseView, removeLicenseKey } from "./keys-store";
import { assignSeat, releaseSeat } from "./seats";

const READ: ErrorCode[] = ["not_found", "org_changed"];
const CHANGE: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];

export function registerRoutes(internals: LicensingInternals) {
  const { directory } = internals;
  internals.routes.push(
    orgRoute(directory, "GET", "/license", async ({ access }) => json(await licenseView(access)), {
      summary: "Get the org's license and paid modules",
      description:
        "The keys, the plan, and each paid module's stage, sources, seats and App use. Needs `platform:license:manage`.",
      auth: "any",
      responses: { 200: licenseViewSchema },
      errors: READ,
    }),
    orgRoute(
      directory,
      "PUT",
      "/license",
      async ({ access, request }) => {
        const body = await readJson(request);
        return json(await addLicenseKey(access, { key: typeof body.key === "string" ? body.key : "" }));
      },
      {
        summary: "Add or replace the org's license key",
        description:
          "Verified offline. A refused key answers `invalid` with `reason`: malformed, unknown-signer, invalid-signature, wrong-scope, not-yet-valid or ended.",
        auth: "any",
        body: licenseKeyBody,
        responses: { 200: licenseViewSchema },
        errors: [...CHANGE, "keys_disabled"],
      },
    ),
    orgRoute(
      directory,
      "DELETE",
      "/license",
      async ({ access }) => {
        await removeLicenseKey(access);
        return noContent();
      },
      {
        summary: "Remove the org's license key",
        description: "Never a billing grant or the installation's key.",
        auth: "any",
        responses: { 204: null },
        errors: [...CHANGE, "keys_disabled"],
      },
    ),
    orgRoute(
      directory,
      "PUT",
      "/license/modules/:module/seats/:user",
      async ({ access, params }) => {
        await assignSeat(access, { moduleId: params.module ?? "", userId: params.user ?? "" });
        return noContent();
      },
      {
        summary: "Assign a member one of a paid module's seats",
        description: "Assigning a seat the member holds already changes nothing.",
        auth: "any",
        params: seatParams,
        responses: { 204: null },
        errors: [...CHANGE, "seat_limit"],
      },
    ),
    orgRoute(
      directory,
      "DELETE",
      "/license/modules/:module/seats/:user",
      async ({ access, params }) => {
        await releaseSeat(access, { moduleId: params.module ?? "", userId: params.user ?? "" });
        return noContent();
      },
      {
        summary: "Release a member's seat",
        auth: "any",
        params: seatParams,
        responses: { 204: null },
        errors: CHANGE,
      },
    ),
  );
}
