/**
 * The audit log (data-model.md, research R11). Records hold ids and labels as plain values, with no foreign keys, so
 * they keep their meaning after anything they mention is removed (FR-016). Triggers make the table append-only.
 */
import { sql } from "drizzle-orm";
import { check, index, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { corePlatform, id, jsonTypeCheck, maxLengthCheck, moduleIdCheck, oneOfCheck } from "./columns";
import { AUDIT_ACTOR_TYPES, AUDIT_DECISIONS, AUDIT_RECORD_KINDS } from "./constants";

export const auditLog = corePlatform.table(
  "audit_log",
  {
    /** A UUIDv7, so records also sort by time. */
    id: id(),
    /** The record's creation time. */
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** NULL means an installation-level record (FR-015a). */
    orgId: uuid("org_id"),
    appId: uuid("app_id"),
    kind: text("kind", { enum: AUDIT_RECORD_KINDS }).notNull(),
    /** The module that recorded a module event; null for every other kind (feature 011). */
    module: text("module"),
    actorType: text("actor_type", { enum: AUDIT_ACTOR_TYPES }).notNull(),
    actorId: uuid("actor_id"),
    actorLabel: text("actor_label"),
    action: text("action").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    decision: text("decision", { enum: AUDIT_DECISIONS }),
    determiningPolicies: jsonb("determining_policies").$type<string[]>().notNull().default([]),
    source: text("source").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * The platform's mark that it wrote this record: an HMAC under the `audit` key over every other field, made as the
     * record is written (src/server/audit/authentic.ts). NULL on records from before records were marked, and on any
     * written with SQL, which the audit chain then leaves out.
     */
    mac: text("mac"),
  },
  (t) => [
    oneOfCheck("audit_log_kind_allowed", t.kind, AUDIT_RECORD_KINDS),
    oneOfCheck("audit_log_actor_type_allowed", t.actorType, AUDIT_ACTOR_TYPES),
    check("audit_log_decision_allowed", sql`${t.decision} is null or ${t.decision} in ('allow', 'deny')`),
    check(
      "audit_log_decision_matches_kind",
      sql`(${t.kind} = 'authorization' and ${t.decision} is not null) or (${t.kind} in ('admin_change', 'authentication', 'module_event') and ${t.decision} is null)`,
    ),
    check("audit_log_module_matches_kind", sql`(${t.kind} = 'module_event') = (${t.module} is not null)`),
    maxLengthCheck("audit_log_module_length", t.module, 63, 1),
    moduleIdCheck("audit_log_module_valid", t.module),
    check("audit_log_app_needs_org", sql`${t.orgId} is not null or ${t.appId} is null`),
    check("audit_log_actor_id_required", sql`${t.actorType} = 'system' or ${t.actorId} is not null`),
    maxLengthCheck("audit_log_actor_label_length", t.actorLabel, 320),
    maxLengthCheck("audit_log_action_length", t.action, 200, 1),
    maxLengthCheck("audit_log_resource_type_length", t.resourceType, 200),
    maxLengthCheck("audit_log_resource_id_length", t.resourceId, 200),
    maxLengthCheck("audit_log_source_length", t.source, 100, 1),
    jsonTypeCheck("audit_log_determining_policies_array", t.determiningPolicies, "array"),
    jsonTypeCheck("audit_log_details_object", t.details, "object"),
    index("audit_log_org_at_idx").on(t.orgId, t.at.desc(), t.id.desc()).where(sql`${t.orgId} is not null`),
    index("audit_log_installation_at_idx").on(t.at.desc(), t.id.desc()).where(sql`${t.orgId} is null`),
    index("audit_log_org_actor_at_idx").on(t.orgId, t.actorId, t.at.desc()),
    index("audit_log_org_action_at_idx").on(t.orgId, t.action, t.at.desc()),
    index("audit_log_org_resource_at_idx").on(t.orgId, t.resourceType, t.resourceId, t.at.desc()),
    index("audit_log_org_decision_at_idx").on(t.orgId, t.decision, t.at.desc()),
    // App-level readers and the App filter (feature 008, research R10). The GIN index on list-page items is in 0017.
    index("audit_log_org_app_at_idx").on(t.orgId, t.appId, t.at.desc(), t.id.desc()).where(sql`${t.orgId} is not null`),
    // The module filter (feature 011, research R3). Only module events have a module, so the index starts empty.
    index("audit_log_org_module_at_idx")
      .on(t.orgId, t.module, t.at.desc(), t.id.desc())
      .where(sql`${t.module} is not null`),
  ],
);
