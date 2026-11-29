/**
 * The Zod schemas of the /authz routes' descriptions (feature 008, research R8): what each route accepts and answers,
 * matching the server functions' return types. Dates are ISO strings, as they are in JSON.
 */
import "server-only";

import { z } from "zod";

import { pageOf, pageQuery } from "../api/paging";
import { guardrailSchema, ruleSchema, rulesSchema } from "./rules";

const iso = z.iso.datetime({ offset: true });
const uuid = z.uuid();
const named = z.strictObject({ id: z.string(), name: z.string() });

export const idParams = z.object({ id: z.uuid() });

const principalType = z.enum(["user", "team", "service_account"]);
export const principalRefSchema = z
  .object({ type: principalType, id: z.uuid() })
  .meta({ id: "AuthzPrincipalRef", description: "A user, team or service account of the org." });

// ---------------------------------------------------------------------------------------------------------------
// The definition, capabilities and pickers

export const definitionSchema = z
  .strictObject({
    modules: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        version: z.string(),
        resourceTypes: z.array(
          z.strictObject({
            name: z.string(),
            cedarType: z.string(),
            label: z.string(),
            description: z.string(),
            scope: z.enum(["app", "org-or-app"]),
            attributes: z.array(
              z.strictObject({
                name: z.string(),
                label: z.string(),
                description: z.string().optional(),
                values: z.array(z.strictObject({ value: z.string(), label: z.string() })).optional(),
              }),
            ),
            tags: z.boolean(),
          }),
        ),
        actions: z.array(
          z.strictObject({
            id: z.string(),
            label: z.string(),
            description: z.string(),
            resourceTypes: z.array(z.string()),
            level: z.enum(["read", "write", "admin", "owner"]),
          }),
        ),
        events: z
          .array(
            z.strictObject({
              id: z.string(),
              label: z.string(),
              description: z.string(),
              resourceTypes: z
                .array(z.string())
                .meta({ description: "Cedar types; empty for events about no resource." }),
            }),
          )
          .meta({ description: "Feature 011: the events the module records in the audit log." }),
        groups: z.array(
          z.strictObject({
            id: z.string(),
            label: z.string(),
            description: z.string(),
            resourceType: z.string().optional(),
          }),
        ),
      }),
    ),
    ruleKinds: z
      .array(
        z.strictObject({
          kind: z.string(),
          label: z.string(),
          fields: z.array(
            z.strictObject({
              name: z.string(),
              label: z.string(),
              type: z.enum(["attribute", "tagKey", "values", "none"]),
            }),
          ),
        }),
      )
      .meta({ description: "The kinds of condition rules can carry: attribute, tag and createdByMe." }),
  })
  .meta({ id: "AuthzDefinition", description: "Every installed module's resource types, actions and groups." });

export const capabilitiesSchema = z
  .strictObject({
    at: z.string().meta({ description: 'The resource checked, such as "platform::Org:<id>".' }),
    allowed: z.record(z.string(), z.boolean()),
  })
  .meta({ id: "AuthzCapabilities" });

export const directorySchema = z
  .strictObject({
    principals: z.array(
      z.strictObject({
        type: principalType,
        id: z.uuid(),
        label: z.string(),
        detail: z.string().optional().meta({ description: "A person's name." }),
      }),
    ),
    apps: z.array(named),
  })
  .meta({ id: "AuthzDirectory", description: "People, teams, service accounts and Apps for pickers." });

// ---------------------------------------------------------------------------------------------------------------
// Roles and permission sets

export const roleSummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    scope: z.enum(["org", "app", "app_only"]),
    builtIn: z.boolean(),
    moduleId: z.string().nullable(),
    permissionSets: z.array(named),
    assignments: z.number().int().nonnegative(),
  })
  .meta({ id: "RoleSummary" });

export const createRoleBody = z.object({
  name: z.string(),
  description: z.string().optional(),
  scope: z.enum(["org", "app"]),
  permissionSetIds: z.array(z.uuid()).min(1).max(50),
});

export const updateRoleBody = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  permissionSetIds: z.array(z.uuid()).min(1).max(50).optional(),
});

const permissionRuleSchema = ruleSchema.meta({ id: "PermissionRule" });
const guardrailSettingsSchema = guardrailSchema.meta({ id: "GuardrailSettings" });

export const permissionSetSummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    kind: z.enum(["role", "guardrail"]),
    builtIn: z.boolean(),
    moduleId: z.string().nullable(),
    currentVersion: z.number().int().positive(),
    roles: z.number().int().nonnegative(),
    updatedAt: iso,
  })
  .meta({ id: "PermissionSetSummary" });

const versionInfo = z.strictObject({
  version: z.number().int().positive(),
  author: z.string().nullable(),
  createdAt: iso,
  rolledBackFrom: z.number().int().nullable(),
});

export const permissionSetDetailSchema = permissionSetSummarySchema
  .extend({
    version: versionInfo.extend({
      rules: z.array(permissionRuleSchema),
      guardrail: guardrailSettingsSchema.nullable(),
      summary: z.string(),
    }),
    versions: z.array(versionInfo),
    includedIn: z.array(named),
    markers: z.array(z.strictObject({ ruleIndex: z.number().int().nonnegative(), reason: z.string() })),
  })
  .meta({ id: "PermissionSetDetail" });

export const permissionSetDraftSchema = z
  .object({
    id: z.uuid().optional().meta({ description: "The permission set to change; leave out to create one." }),
    kind: z.enum(["role", "guardrail"]),
    name: z.string(),
    description: z.string().optional(),
    rules: rulesSchema,
    guardrail: guardrailSettingsSchema.optional(),
  })
  .meta({ id: "PermissionSetDraft" });

export const savePermissionSetBody = permissionSetDraftSchema.extend({
  baseVersion: z
    .number()
    .int()
    .nullable()
    .optional()
    .meta({ description: "The current version you edited, or null for a new permission set." }),
});

export const rollbackBody = z.object({
  toVersion: z.number().int().positive(),
  baseVersion: z.number().int().positive().meta({ description: "The current version you saw." }),
});

export const permissionSetPreviewSchema = z
  .strictObject({
    summary: z.array(z.string()),
    changes: z.array(z.strictObject({ kind: z.enum(["added", "removed", "changed"]), summary: z.string() })),
    affected: z.strictObject({
      roles: z.array(named),
      users: z.number().int().nonnegative(),
      teams: z.number().int().nonnegative(),
      serviceAccounts: z.number().int().nonnegative(),
    }),
    problems: z.array(z.string()),
    warnings: z.array(z.string()),
  })
  .meta({ id: "PermissionSetPreview" });

// ---------------------------------------------------------------------------------------------------------------
// Explanations and assignments

const resourceRefSchema = z
  .object({
    type: z.string().meta({ description: '"platform::Org", "platform::App" or "<module>::<Type>".' }),
    id: z.string().optional(),
    appId: z.uuid().nullable().optional(),
    attributes: z.record(z.string(), z.string()).optional(),
    tags: z.record(z.string(), z.string()).optional(),
    createdBy: z.uuid().nullable().optional(),
  })
  .meta({ id: "AuthzResourceRef" });

export const simulateBody = z.object({
  principal: principalRefSchema,
  action: z.string(),
  resource: resourceRefSchema,
});

export const explanationSchema = z
  .strictObject({
    decision: z.enum(["allow", "deny"]),
    reasons: z.array(
      z.strictObject({
        kind: z.enum(["rule", "guardrail", "system"]),
        role: z.string().optional(),
        permissionSet: z.string().optional(),
        rule: z.string().optional(),
        via: z.string().optional(),
      }),
    ),
  })
  .meta({ id: "AuthzExplanation" });

export const effectiveQuery = z.object({
  principalType,
  principalId: z.uuid(),
  app: z.uuid().optional().meta({ description: "For one App; the whole org when left out." }),
  module: z.string().optional(),
});

export const effectivePermissionsSchema = z
  .strictObject({
    modules: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        actions: z.array(
          z.strictObject({
            action: z.string(),
            label: z.string(),
            state: z.enum(["allowed", "some", "denied"]),
            limits: z.array(z.string()).optional(),
          }),
        ),
      }),
    ),
  })
  .meta({ id: "EffectivePermissions" });

export const assignmentSchema = z
  .strictObject({
    id: z.uuid(),
    role: named,
    principal: z.strictObject({ type: principalType, id: z.uuid(), label: z.string() }),
    app: named.nullable(),
    createdAt: iso,
  })
  .meta({ id: "RoleAssignment" });

export const assignmentsQuery = pageQuery.extend({
  role: z.uuid().optional(),
  principalType: principalType.optional(),
  principalId: z.uuid().optional().meta({ description: "With principalType." }),
  app: z.uuid().optional(),
});

export const assignmentPage = pageOf(assignmentSchema);

export const assignBody = z.object({
  roleId: z.uuid(),
  principal: principalRefSchema,
  appId: z.uuid().nullable().optional().meta({ description: "An App, or null for the whole org." }),
});

// ---------------------------------------------------------------------------------------------------------------
// Backend services

const stringRecord = <T extends z.ZodType>(value: T) => z.record(z.string(), value);

export const bundleSchema = z
  .strictObject({
    format: z.literal(1),
    org: uuid,
    version: z.string().meta({ description: '"<org version>.<builtins version>"' }),
    policies: stringRecord(z.string()).meta({ description: "Every policy a check might need, by id, as Cedar text." }),
    system: z.array(z.string()),
    guardrails: z.array(
      z.strictObject({ policy: z.string(), set: z.string(), apps: z.union([z.literal("all"), z.array(z.string())]) }),
    ),
    permissionSets: stringRecord(z.array(z.string())),
    roles: stringRecord(z.array(z.string())),
    assignments: z.array(
      z.strictObject({
        id: z.string(),
        role: z.string(),
        user: z.string().optional(),
        team: z.string().optional(),
        serviceAccount: z.string().optional(),
        app: z.string().nullable(),
      }),
    ),
    teams: stringRecord(z.array(z.string())),
    apps: z.array(z.string()),
    appModules: stringRecord(z.array(z.string())),
    paidModules: z.array(z.string()).optional(),
    extensionActions: stringRecord(z.strictObject({ feature: z.string(), use: z.enum(["read", "remove", "change"]) }))
      .optional()
      .meta({ description: "Actions that extensions declare, with their licensed feature. Console use only." }),
    entitlements: stringRecord(z.string().nullable()).optional().meta({
      description:
        "Module id → when its actions stop: the read-only start. Kept for backends that predate `licensing`.",
    }),
    // Feature 009 (specs/009-licensing-paid-modules/contracts/authz-bundle.md).
    licensing: stringRecord(
      z.strictObject({
        endsAt: z.string().nullable().optional(),
        readOnlyAt: z.string().nullable(),
        lockedAt: z.string().nullable(),
        seats: z.array(z.string()).optional(),
        overLimitSeats: z.array(z.string()).optional(),
        overLimitApps: z.array(z.string()).optional(),
      }),
    )
      .optional()
      .meta({ description: "Each entitled module's license terms." }),
    licenseKeys: z
      .array(z.string())
      .optional()
      .meta({ description: "The license keys covering the org, for paid modules' own verification." }),
    licensingRefreshAt: z
      .string()
      .optional()
      .meta({ description: "When a license source locks; fetch the bundle again, without If-None-Match, after it." }),
    invalidLicenseKeys: z
      .array(z.strictObject({ scope: z.enum(["org", "installation"]), reason: z.string() }))
      .optional(),
    disabled: z.strictObject({
      users: z.array(z.string()),
      apps: z.array(z.string()),
      teams: z.array(z.string()),
      serviceAccounts: z.array(z.string()),
    }),
    actions: z.array(
      z.strictObject({
        id: z.string(),
        parents: z.array(z.string()),
        level: z.enum(["read", "write", "admin", "owner"]).optional(),
        appliesTo: z
          .array(z.string())
          .optional()
          .meta({ description: "The action's resource types, as Cedar types. Groups have none." }),
      }),
    ),
    resourceTypes: stringRecord(z.enum(["app", "org-or-app"]))
      .optional()
      .meta({
        description:
          "Each module resource type's scope. A backend refuses an unlisted type, an `app` resource without its App, and an action on a type it doesn't apply to.",
      }),
    requiredAttributes: stringRecord(z.array(z.string())).optional().meta({
      description:
        "The attributes every check on a resource type must pass, by Cedar type. A backend denies a check that leaves one out. Absent when no module declares one.",
    }),
    events: z
      .array(z.strictObject({ id: z.string(), resourceTypes: z.array(z.string()) }))
      .optional()
      .meta({
        description:
          "Feature 011: the module events a backend may record, with their Cedar resource types (none: the event is about no resource). A backend refuses any other event.",
      }),
    labels: z.strictObject({
      policies: stringRecord(
        z.strictObject({
          kind: z.enum(["rule", "guardrail", "system"]),
          actions: z.union([z.array(z.string()), z.literal("all")]).optional(),
          permissionSetId: z.string().optional(),
          permissionSet: z.string().optional(),
          ruleIndex: z.number().int().optional(),
          rule: z.string().optional(),
        }),
      ),
      roles: stringRecord(z.string()),
      permissionSets: stringRecord(z.string()),
      teams: stringRecord(z.string()),
      apps: stringRecord(z.string()),
    }),
  })
  .meta({ id: "AuthzBundle", description: "An org's policies and data, for backends that decide locally." });

const policyIds = z.array(z.string().min(1).max(200)).max(1000);
const resourceShape = z.object({
  type: z.string().regex(/^[a-z][a-z0-9_]*::[A-Z][A-Za-z0-9]*$/),
  id: z.string().min(1).max(200).optional(),
});

/** One decision a backend made, as it reports it (contracts/http.md, "Decision records"). */
export const decisionRecordSchema = z
  .object({
    id: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      .meta({ description: "A UUIDv7, which makes a resent record count once." }),
    org: uuid,
    app: uuid.nullable().optional(),
    at: iso,
    principal: z.object({ type: z.enum(["user", "service_account"]), id: uuid }),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9-]*:[a-z0-9:*-]+$/)
      .max(200),
    resource: resourceShape,
    decision: z.enum(["allow", "deny"]),
    policies: policyIds,
    error: z.string().max(2000).nullable().optional(),
    items: z
      .array(
        z.object({
          resource: resourceShape.extend({ id: z.string().min(1).max(200) }),
          decision: z.enum(["allow", "deny"]),
          policies: policyIds,
          error: z.string().max(2000).nullable().optional(),
        }),
      )
      .min(1)
      .max(200)
      .optional()
      .meta({ description: "A batch: one decision per resource, all of the record's resource type." }),
  })
  .meta({ id: "BackendDecisionRecord" });

export const decisionsBody = z.object({ records: z.array(decisionRecordSchema).min(1).max(500) });

/** One module event a backend recorded (feature 011, specs/011-module-audit-api/contracts/backend-api.md). */
export const eventRecordSchema = z
  .object({
    kind: z.literal("module_event").optional().meta({ description: "The spool line's own field; ignored." }),
    id: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      .meta({ description: "A UUIDv7, which makes a resent event count once." }),
    org: uuid,
    app: uuid.nullable().optional().meta({ description: "Omitted or null for an org-level event." }),
    at: iso,
    principal: z
      .object({ type: z.enum(["user", "service_account"]), id: uuid })
      .optional()
      .meta({ description: "Who the backend acted for. Omitted: the backend acted on its own." }),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9-]*:[a-z0-9:-]+$/)
      .max(200),
    resource: resourceShape.optional(),
    details: z.unknown().optional().meta({
      description:
        "A JSON object of at most 16,384 bytes in canonical form, 5 levels deep, with no field named like a secret and no value in a credential format.",
    }),
  })
  .meta({ id: "ModuleEventRecord" });

export const eventsBody = z.object({ records: z.array(eventRecordSchema).min(1).max(500) });
