/** Installed modules. Installation-wide, not per org (data-model.md). */
import { sql } from "drizzle-orm";
import { check, jsonb, text } from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, jsonTypeCheck, moduleIdCheck, updatedAt } from "./columns";

export const moduleRegistry = corePlatform.table(
  "module_registry",
  {
    id: id(),
    moduleId: text("module_id").notNull().unique("module_registry_module_id_unique"),
    version: text("version").notNull(),
    actions: jsonb("actions").$type<unknown[]>().notNull().default([]),
    resourceTypes: jsonb("resource_types").$type<unknown[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    moduleIdCheck("module_registry_module_id_valid", t.moduleId),
    check(
      "module_registry_version_semver",
      sql`${t.version} ~ '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?(\\+[0-9A-Za-z.-]+)?$'`,
    ),
    jsonTypeCheck("module_registry_actions_array", t.actions, "array"),
    jsonTypeCheck("module_registry_resource_types_array", t.resourceTypes, "array"),
  ],
);
