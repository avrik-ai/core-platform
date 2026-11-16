/** Installed modules. Installation-wide, not per org (data-model.md). */
import { sql } from "drizzle-orm";
import { check, jsonb, text } from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, jsonTypeCheck, moduleIdCheck, oneOfCheck, updatedAt } from "./columns";
import { MODULE_REGISTRY_KINDS } from "./constants";

export const moduleRegistry = corePlatform.table(
  "module_registry",
  {
    id: id(),
    moduleId: text("module_id").notNull().unique("module_registry_module_id_unique"),
    version: text("version").notNull(),
    /** "module", or "extension" for an extension's licensed feature (feature 012, research R10). */
    kind: text("kind", { enum: MODULE_REGISTRY_KINDS }).notNull().default("module"),
    actions: jsonb("actions").$type<unknown[]>().notNull().default([]),
    resourceTypes: jsonb("resource_types").$type<unknown[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    moduleIdCheck("module_registry_module_id_valid", t.moduleId),
    oneOfCheck("module_registry_kind_allowed", t.kind, MODULE_REGISTRY_KINDS),
    check(
      "module_registry_version_semver",
      sql`${t.version} ~ '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?(\\+[0-9A-Za-z.-]+)?$'`,
    ),
    jsonTypeCheck("module_registry_actions_array", t.actions, "array"),
    jsonTypeCheck("module_registry_resource_types_array", t.resourceTypes, "array"),
  ],
);
