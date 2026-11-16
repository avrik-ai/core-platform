/**
 * The security routes' description schemas (feature 008, research R8): what feature 007's routes accept and answer.
 * Responses match the server functions' return types.
 */
import "server-only";

import { z } from "zod";

import type { ErrorCode } from "../api/errors";

const iso = z.iso.datetime({ offset: true });

export const orgTenantSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    edition: z.string(),
    createdAt: iso,
    owners: z.array(z.strictObject({ userId: z.uuid(), name: z.string(), email: z.string() })),
  })
  .meta({ id: "OrgTenant", description: "The org's details and its Org Owners." });

export const READ_ERRORS: ErrorCode[] = ["not_found"];
