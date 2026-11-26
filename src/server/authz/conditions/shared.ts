/** What the three condition kinds share: their values, and their words and Cedar for one value or several. */
import "server-only";

import { z } from "zod";

import { cedarString } from "../cedar-string";
import type { DefinedResourceType } from "../schema";

/** A value a condition tests for: 1 to 200 characters. */
export const conditionValue = z.string().trim().min(1).max(200);
/** 1 to 20 values. */
export const conditionValues = z.array(conditionValue).min(1).max(20);

/** "a", "a or b", "a, b or c". */
export function either(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
}

/** `subject == "a"`, or `["a", "b"].contains(subject)`. */
export function oneOf(values: string[], subject: string): string {
  const literals = values.map(cedarString);
  return literals.length === 1 ? `${subject} == ${literals[0]}` : `[${literals.join(", ")}].contains(${subject})`;
}

/** The type's name in the plural and lower case, such as "projects". */
export function plural(type: DefinedResourceType): string {
  const label = type.label.toLowerCase();
  return label.endsWith("s") ? label : `${label}s`;
}

/** Whether every value of `allow` is one of `deny`'s, so a Deny on `deny` applies wherever an Allow on `allow` does. */
export function valuesCovered(deny: string[], allow: string[]): boolean {
  return allow.every((value) => deny.includes(value));
}
