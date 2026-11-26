/** `attribute`: one of a resource type's declared attributes is one of some values, such as "Environment is Production
 * or Sandbox". */
import "server-only";

import { z } from "zod";

import type { RuleKind } from "../rule-kinds";
import { conditionValues, either, oneOf, plural, valuesCovered } from "./shared";

export type AttributeCondition = { kind: "attribute"; name: string; values: string[] };

export const attributeKind: RuleKind<AttributeCondition> = {
  kind: "attribute",
  label: "Attribute is",
  fields: [
    { name: "name", label: "Attribute", type: "attribute" },
    { name: "values", label: "Values", type: "values" },
  ],
  schema: z.object({ kind: z.literal("attribute"), name: z.string().min(1).max(63), values: conditionValues }),
  problems: (condition, type) => {
    const attribute = type.attributes[condition.name];
    if (!attribute) return [`${plural(type)} have no "${condition.name}" to test`];
    const declared = attribute.values?.map((option) => option.value);
    if (!declared) return [];
    return condition.values
      .filter((value) => !declared.includes(value))
      .map((value) => `"${value}" isn't a possible ${attribute.label.toLowerCase()}`);
  },
  compile: (condition) => `resource has ${condition.name} && ${oneOf(condition.values, `resource.${condition.name}`)}`,
  summary: (condition, labels) =>
    `${labels.attribute(condition.name)} is ${either(condition.values.map((value) => labels.value(condition.name, value)))}`,
  covers: (deny, allow) => deny.name === allow.name && valuesCovered(deny.values, allow.values),
  witnesses: (condition) => condition.values.map((value) => ({ attributes: { [condition.name]: value } })),
};
