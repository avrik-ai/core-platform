/**
 * The console's brand on the server (feature 007, research R13 and R14): feature 003's email options from the brand,
 * and the contrast checks for module and org accents. Brand colors are theme definitions, so this file holds literal
 * colors, like the theme files (scripts/check-tokens.ts).
 */
import "server-only";

import type { Brand } from "../../ui/brand/define-brand";
import type { BrandEmailOptions } from "../auth/emails";

/** Feature 003's email options from the console's brand. Completed by task T062. */
export function brandEmailOptions(brand: Brand, _baseURL: string): BrandEmailOptions {
  return { name: brand.name };
}
