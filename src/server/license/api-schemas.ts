/**
 * The schemas of feature 009's route descriptions (feature 008, research R8): what License and modules' routes take
 * and answer (specs/009-licensing-paid-modules/contracts/http.md). Dates are ISO strings in JSON.
 */
import "server-only";

import { z } from "zod";

const iso = z.iso.datetime({ offset: true });
const stage = z.enum(["not-licensed", "active", "expiring", "grace", "read-only", "locked"]);

export const licenseKeyBody = z
  .strictObject({ key: z.string().max(16_384).meta({ description: "The license key, as Avrik sent it." }) })
  .meta({ id: "LicenseKeyBody" });

export const seatParams = z.object({ module: z.string(), user: z.uuid() });

const person = z.strictObject({ userId: z.uuid(), name: z.string(), email: z.string() });

export const licenseViewSchema = z
  .strictObject({
    orgId: z.uuid(),
    installationId: z.uuid(),
    canAddKeys: z.boolean().meta({ description: "False on hosted installs, which take licenses from billing." }),
    plan: z.enum(["pro", "enterprise"]).nullable(),
    keys: z.array(
      z.strictObject({
        scope: z.enum(["org", "installation"]),
        licenseId: z.string(),
        customer: z.string(),
        edition: z.enum(["pro", "enterprise"]),
        startsAt: iso,
        endsAt: iso,
        test: z.boolean().meta({ description: "Signed by a test key." }),
        invalid: z
          .strictObject({ reason: z.string() })
          .nullable()
          .meta({ description: "Why the key no longer verifies; it then counts for nothing." }),
      }),
    ),
    modules: z.array(
      z.strictObject({
        moduleId: z.string(),
        label: z.string().nullable().meta({ description: "Null when this console doesn't include the module." }),
        installed: z.boolean(),
        stage,
        endsAt: iso.nullable(),
        nextStageAt: iso.nullable(),
        sources: z.array(z.enum(["org-key", "installation-key", "subscription"])),
        seats: z
          .strictObject({
            limit: z.number().int(),
            holders: z.array(
              person.extend({
                assignedAt: iso,
                overLimit: z.boolean(),
                unused: z.boolean().meta({ description: "The holder no longer has any of the module's roles." }),
              }),
            ),
            withoutSeat: z.array(person),
          })
          .nullable(),
        apps: z
          .strictObject({
            limit: z.number().int(),
            used: z.number().int(),
            overLimit: z.array(z.strictObject({ appId: z.uuid(), name: z.string() })),
          })
          .nullable(),
      }),
    ),
  })
  .meta({ id: "LicenseView" });
