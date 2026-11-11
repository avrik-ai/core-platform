import type { Brand } from "@avrik/core-platform/ui";
import { defineBrand } from "@avrik/core-platform/ui";

/**
 * The playground's brands (feature 007, research R17): the platform default, which needs no entry, and each Avrik
 * product's. None of the product repositories next to this one has final product assets: the only marks there are
 * Avrik AI's own (`avrik-website/docs/brand-kit`, copied into a product's `public/brand`), which are
 * proprietary and stay out of this Apache-2.0 repository. So every product uses a placeholder wordmark, and its name
 * says so. Replace a placeholder's files in `public/brands/{id}/` and `app/_brands/{id}.css` once the product has a
 * final brand, and note where they came from here.
 */
const placeholder = (id: string, name: string) =>
  defineBrand({
    name: `${name} (placeholder)`,
    logo: {
      light: `/brands/${id}/logo-light.svg`,
      dark: `/brands/${id}/logo-dark.svg`,
      mark: `/brands/${id}/mark.svg`,
    },
    favicon: `/brands/${id}/mark.svg`,
  });

export const playgroundBrands = {
  studio: placeholder("studio", "Studio"),
  cloudops: placeholder("cloudops", "CloudOps"),
  insights: placeholder("insights", "Insights"),
  forecast: placeholder("forecast", "Forecast"),
  compliance: placeholder("compliance", "Compliance"),
} satisfies Record<string, Brand>;

export type PlaygroundBrandId = keyof typeof playgroundBrands;

export const PLAYGROUND_BRAND_IDS = Object.keys(playgroundBrands) as PlaygroundBrandId[];

export function isPlaygroundBrandId(value: string | undefined): value is PlaygroundBrandId {
  return value !== undefined && Object.hasOwn(playgroundBrands, value);
}
