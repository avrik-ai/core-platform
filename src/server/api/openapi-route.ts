/**
 * GET /api/core-platform/v1/openapi.json: the versioned API's description, for the console's own version, without a
 * credential (feature 008, FR-024). It's the committed src/api/openapi.json, which scripts/generate-openapi.ts writes.
 */
import "server-only";

import { z } from "zod";

import document from "../../api/openapi.json";
import type { AuthParts } from "../auth/internals";

export function registerOpenApiRoute(parts: AuthParts) {
  parts.apiRoutes.push({
    method: "GET",
    path: "/openapi.json",
    tag: "api",
    api: {
      summary: "The API's OpenAPI 3.1 description",
      auth: "none",
      responses: { 200: z.object({ openapi: z.string(), info: z.object({ version: z.string() }) }).loose() },
    },
    handle: async () => Response.json(document, { headers: { "cache-control": "public, max-age=300" } }),
  });
}
