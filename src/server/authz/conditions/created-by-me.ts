/** `createdByMe`: the person created the resource. Platform types don't record a creator. */
import "server-only";

import { z } from "zod";

import type { RuleKind } from "../rule-kinds";
import { plural } from "./shared";

export type CreatedByMeCondition = { kind: "createdByMe" };

export const createdByMeKind: RuleKind<CreatedByMeCondition> = {
  kind: "createdByMe",
  label: "Only resources the person created",
  fields: [{ name: "createdByMe", label: "Only resources the person created", type: "none" }],
  schema: z.object({ kind: z.literal("createdByMe") }),
  problems: (_condition, type) => (type.module === "platform" ? [`${plural(type)} don't record who created them`] : []),
  compile: () => "resource has createdBy && resource.createdBy == principal",
  summary: () => "they created it",
  covers: () => true,
  witnesses: () => [{ createdByPrincipal: true }],
};
