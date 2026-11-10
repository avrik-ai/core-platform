/**
 * The permission builder's rule model (data-model.md, permission_set_versions.rules). Rules are the source of truth;
 * Cedar is generated from them (research R5).
 */
import "server-only";

import { z } from "zod";

const value = z.string().trim().min(1).max(200);
const id = z.uuid();

export const conditionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("attribute"), name: z.string().min(1).max(63), values: z.array(value).min(1).max(20) }),
  z.object({ kind: z.literal("tag"), key: value, values: z.array(value).min(1).max(20) }),
  z.object({ kind: z.literal("createdByMe") }),
]);

export const ruleSchema = z.object({
  effect: z.enum(["allow", "deny"]),
  /** A module id, or "*" for built-in "everything" rules. */
  module: z.string().min(1).max(63),
  /** A resource type name in the module, or "*" with module "*". */
  resourceType: z.string().min(1).max(63),
  /** Actions or declared groups, or "all" for the resource type's group. */
  actions: z.union([z.literal("all"), z.array(z.string().min(1).max(200)).min(1).max(100)]),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("assigned") }),
    z.object({ kind: z.literal("apps"), appIds: z.array(id).min(1).max(100) }),
    z.object({ kind: z.literal("resources"), resourceIds: z.array(value).min(1).max(100) }),
  ]),
  conditions: z.array(conditionSchema).max(20).default([]),
  /** Built-in "everything" rules only: actions they don't cover. */
  except: z.array(z.string()).optional(),
});

export const guardrailSchema = z.object({
  apps: z.union([z.literal("all"), z.array(id).min(1).max(100)]),
  exemptRoleIds: z.array(id).max(50),
});

export type PermissionCondition = z.infer<typeof conditionSchema>;
export type PermissionRule = z.infer<typeof ruleSchema>;
export type GuardrailSettings = z.infer<typeof guardrailSchema>;

export const rulesSchema = z.array(ruleSchema).min(1).max(200);
