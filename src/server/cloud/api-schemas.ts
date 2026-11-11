/**
 * The cloud routes' description schemas (feature 008, research R8): what feature 006's routes accept and answer.
 * Responses match the server functions' return types (./common, ./accounts, ./access, ./connections, ./setup). Request
 * bodies follow the functions' Zod inputs, which they still parse; transforms are left out, so the document shows what
 * a caller sends.
 */
import "server-only";

import { z } from "zod";

import {
  CLOUD_ALLOWED_REGIONS_LIMIT,
  CLOUD_CHECK_OUTCOMES,
  CLOUD_CHECK_TRIGGERS,
  CLOUD_REGION_PATTERN,
} from "../../db/schema/constants";
import type { ErrorCode } from "../api/errors";
import { pageQuery } from "../api/paging";
import { nameInput, regionInput, scopeInput } from "./common";

const iso = z.iso.datetime({ offset: true });
const person = z.strictObject({ id: z.uuid(), name: z.string() });

export const cloudScopeSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("org") }),
    z.strictObject({
      kind: z.literal("apps"),
      apps: z.array(z.strictObject({ id: z.uuid(), name: z.string(), removed: z.boolean() })),
    }),
  ])
  .meta({ id: "CloudScope", description: "Every App in the org, or the Apps listed." });

export const cloudCheckSchema = z
  .strictObject({
    at: iso,
    trigger: z.enum(CLOUD_CHECK_TRIGGERS),
    outcome: z.enum(CLOUD_CHECK_OUTCOMES),
    reachedAccountId: z.string().nullable(),
    reason: z.string().nullable(),
    warnings: z.array(
      z.strictObject({
        module: z.string().nullable(),
        kind: z.enum(["missing_permission", "unchecked", "region_disabled"]),
        action: z.string().optional(),
        region: z.string().optional(),
        message: z.string(),
      }),
    ),
  })
  .meta({ id: "CloudCheck" });

export const cloudAccountSummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    provider: z.enum(["aws", "azure", "gcp"]),
    providerAccountId: z.string().meta({ description: "The AWS account number." }),
    scope: cloudScopeSchema,
    status: z.enum(["connected", "error", "disconnected"]),
    statusReason: z.string().nullable(),
    failingSince: iso.nullable(),
    defaultRegion: z.string().nullable(),
    allowedRegions: z.array(z.string()).meta({ description: "Empty: any region." }),
    lastCheck: cloudCheckSchema.nullable(),
    lastUsedAt: iso.nullable(),
    connectedBy: person.nullable(),
    connectedAt: iso.nullable(),
    simulated: z.boolean(),
    base: z.string().meta({ description: "Send back unchanged with a change." }),
  })
  .meta({ id: "CloudAccountSummary" });

export const cloudConnectionSummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    provider: z.literal("aws"),
    status: z.enum(["pending", "expired", "completed", "cancelled"]),
    expectedAccountId: z.string().nullable(),
    scope: cloudScopeSchema,
    defaultRegion: z.string().nullable(),
    allowedRegions: z.array(z.string()),
    expiresAt: iso,
    lastError: z
      .strictObject({ code: z.string(), message: z.string(), at: iso })
      .nullable()
      .meta({ description: "Why the last attempt to complete it failed." }),
    createdBy: person.nullable(),
    createdAt: iso,
    accountId: z.uuid().nullable().meta({ description: "Set when this connection reconnects an existing account." }),
  })
  .meta({ id: "CloudConnectionSummary" });

export const cloudAccountListSchema = z
  .strictObject({
    items: z.array(cloudAccountSummarySchema),
    pending: z
      .array(cloudConnectionSummarySchema)
      .meta({ description: "Unfinished connections, on the first page, for org-wide readers." }),
    next: z.string().nullable(),
    canManage: z.boolean().meta({ description: "Whether you may connect, test, change and disconnect accounts." }),
  })
  .meta({ id: "CloudAccountList" });

export const cloudAccountDetailsSchema = cloudAccountSummarySchema
  .extend({
    checks: z.array(cloudCheckSchema),
    connections: z.array(cloudConnectionSummarySchema),
    externalId: z.string().nullable().meta({ description: "The current connection's external ID; managers only." }),
    roleArn: z.string().nullable().meta({ description: "The current connection's role ARN; managers only." }),
    canManage: z.boolean(),
  })
  .meta({ id: "CloudAccountDetails" });

const templateSchema = z.strictObject({ body: z.string(), fileName: z.string(), sha256: z.string() });

const templateGrantSchema = z
  .strictObject({
    module: z.string().nullable().meta({ description: "null for the platform's own grant." }),
    label: z.string(),
    description: z.string(),
    actions: z.array(z.string()),
  })
  .meta({ id: "CloudTemplateGrant" });

export const cloudConnectionSetupSchema = cloudConnectionSummarySchema
  .extend({
    externalId: z.string(),
    template: templateSchema.meta({ description: "The CloudFormation template that creates the role." }),
    oneClickUrl: z.string().nullable().meta({ description: "A CloudFormation quick-create link, when published." }),
    grants: z.array(templateGrantSchema),
    instructions: z.array(z.string()),
  })
  .meta({ id: "CloudConnectionSetup" });

export const cloudTemporaryAccessSchema = z
  .strictObject({
    provider: z.literal("aws"),
    accountId: z.uuid(),
    providerAccountId: z.string(),
    regions: z.array(z.string()).nullable().meta({ description: "null: not limited to regions." }),
    expiresAt: iso,
    aws: z
      .strictObject({ accessKeyId: z.string(), secretAccessKey: z.string(), sessionToken: z.string() })
      .meta({ description: "Short-lived AWS credentials. Don't log or store them." }),
  })
  .meta({ id: "CloudTemporaryAccess" });

export const usableCloudAccountSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    provider: z.literal("aws"),
    providerAccountId: z.string(),
    defaultRegion: z.string().nullable(),
    allowedRegions: z.array(z.string()),
    usable: z.boolean().meta({ description: "false while the account's checks are failing." }),
    simulated: z.boolean(),
  })
  .meta({ id: "UsableCloudAccount" });

export const usableCloudAccountList = z.strictObject({ items: z.array(usableCloudAccountSchema), next: z.null() });

export const cloudSetupSchema = z
  .strictObject({
    providers: z.array(z.strictObject({ id: z.literal("aws"), simulated: z.boolean(), oneClick: z.boolean() })),
    defaultRegion: z.string().nullable(),
    templateModules: z
      .array(z.string())
      .meta({ description: "The stored choice, or the modules the org is entitled to." }),
    modules: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        entitled: z.boolean(),
        permissions: z.array(
          z.strictObject({ label: z.string(), description: z.string(), actions: z.array(z.string()) }),
        ),
      }),
    ),
    template: templateSchema.nullable().meta({ description: "null when no provider is configured." }),
    grants: z.array(templateGrantSchema),
    base: z.string().meta({ description: "Send back unchanged with a change." }),
  })
  .meta({ id: "CloudSetup" });

// Requests.

const regions = z.array(regionInput).max(CLOUD_ALLOWED_REGIONS_LIMIT);
const region = z.string().regex(new RegExp(CLOUD_REGION_PATTERN)).meta({ description: "Such as eu-west-1." });

export const accountParams = z.object({ accountId: z.uuid() });
export const connectionParams = z.object({ connectionId: z.uuid() });
const appQuery = z.uuid().optional().meta({ description: "The current App, unless the body names it as `appId`." });

export const listAccountsQuery = pageQuery.extend({
  q: z.string().max(200).optional().meta({ description: "Matches the name or the AWS account number." }),
  provider: z.enum(["aws", "azure", "gcp"]).optional(),
  status: z.enum(["connected", "error", "disconnected", "pending", "expired"]).optional(),
  app: z.uuid().optional().meta({ description: "Only accounts available to this App." }),
});

export const updateAccountBody = z.object({
  base: z.string(),
  name: nameInput.optional(),
  scope: scopeInput.optional(),
  defaultRegion: region.nullable().optional(),
  allowedRegions: regions.optional().meta({ description: "Empty: any region." }),
});

export const disconnectBody = z.object({
  base: z.string(),
  confirmName: z.string().meta({ description: "The account's name, typed exactly." }),
});

export const accessQuery = z.object({ app: appQuery });
export const accessBody = z.object({
  action: z.string().meta({ description: "A module's action on its cloud account type." }),
  appId: z.uuid().optional().meta({ description: "The current App, in place of `?app=`." }),
  regions: regions.optional().meta({ description: "Defaults to the default region, else every allowed region." }),
  durationSeconds: z.number().int().min(900).max(3600).optional(),
});

export const usableQuery = z.object({
  action: z.string().meta({ description: "A module's action on its cloud account type." }),
  app: appQuery,
});

export const startConnectionBody = z.object({
  provider: z.literal("aws"),
  name: nameInput,
  expectedAccountId: z.string().optional().meta({ description: "The 12-digit AWS account number, if known." }),
  scope: scopeInput,
  defaultRegion: region.nullable().optional().meta({ description: "Defaults to the org's default region." }),
  allowedRegions: regions.optional(),
  templateModules: z.array(z.string().max(64)).max(100).optional(),
  accountId: z.uuid().optional().meta({ description: "A disconnected account to reconnect." }),
});

export const completeConnectionBody = z.object({
  roleArn: z.string().min(1).max(2048).meta({ description: "From the stack's Outputs tab." }),
  confirmAccountId: z
    .string()
    .optional()
    .meta({ description: "The account the role reached, when completing answered `confirm_account`." }),
});

export const updateSetupBody = z.object({
  base: z.string(),
  defaultRegion: region.nullable().optional(),
  templateModules: z
    .array(z.string().max(64))
    .max(100)
    .nullable()
    .optional()
    .meta({ description: "null resets to the modules the org is entitled to." }),
});

export const READ_ERRORS: ErrorCode[] = ["not_found"];
export const CHANGE_ERRORS: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];
