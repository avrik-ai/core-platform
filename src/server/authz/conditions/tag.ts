/** `tag`: a resource's tag is one of some values, such as "tag team is data or ml". */
import "server-only";

import { z } from "zod";

import { cedarString } from "../cedar-string";
import type { RuleKind } from "../rule-kinds";
import { conditionValue, conditionValues, either, oneOf, plural, valuesCovered } from "./shared";

export type TagCondition = { kind: "tag"; key: string; values: string[] };

export const tagKind: RuleKind<TagCondition> = {
  kind: "tag",
  label: "Tag is",
  fields: [
    { name: "key", label: "Tag", type: "tagKey" },
    { name: "values", label: "Values", type: "values" },
  ],
  schema: z.object({ kind: z.literal("tag"), key: conditionValue, values: conditionValues }),
  problems: (_condition, type) => (type.tags ? [] : [`${plural(type)} don't have tags`]),
  compile: (condition) => {
    const key = cedarString(condition.key);
    return `resource.hasTag(${key}) && ${oneOf(condition.values, `resource.getTag(${key})`)}`;
  },
  summary: (condition) => `tag ${condition.key} is ${either(condition.values)}`,
  covers: (deny, allow) => deny.key === allow.key && valuesCovered(deny.values, allow.values),
  witnesses: (condition) => condition.values.map((value) => ({ tags: { [condition.key]: value } })),
};
