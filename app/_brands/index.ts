import type { Brand } from "@avrik/core-platform/ui";
import { defineBrand } from "@avrik/core-platform/ui";

/** Samples for checking that brands work. They are invented and aren't real product brands. */
export const sampleBrands = {
  "soft-pop": defineBrand({
    name: "Soft Pop",
    logo: {
      light: "/brands/soft-pop-light.svg",
      dark: "/brands/soft-pop-dark.svg",
      mark: "/brands/soft-pop-mark.svg",
    },
  }),
  tangerine: defineBrand({ name: "Tangerine", logo: { light: "/brands/tangerine.svg" } }),
} satisfies Record<string, Brand>;

export type SampleBrandId = keyof typeof sampleBrands;

export const SAMPLE_BRAND_IDS = Object.keys(sampleBrands) as SampleBrandId[];

export function isSampleBrandId(value: string | undefined): value is SampleBrandId {
  return value !== undefined && value in sampleBrands;
}
