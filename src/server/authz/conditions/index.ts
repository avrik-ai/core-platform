/** The built-in condition kinds for permission rules, compiled to Cedar. */
import "server-only";

import type { RuleKind } from "../rule-kinds";
import { attributeKind } from "./attribute";
import { createdByMeKind } from "./created-by-me";
import { tagKind } from "./tag";

export { attributeKind } from "./attribute";
export { createdByMeKind } from "./created-by-me";
export { tagKind } from "./tag";

/** Every built-in kind. Each kind's condition type narrows RuleKind's, so they're widened here. */
export const BUILT_IN_RULE_KINDS = [attributeKind, tagKind, createdByMeKind] as unknown as RuleKind[];
