import type { Brand } from "@avrik-ai/core-platform/ui";
import { defineBrand } from "@avrik-ai/core-platform/ui";

/**
 * The playground's example brands: the platform default, which needs no entry, and five sample brands that show a
 * product's brand reaching every screen, in light and dark mode. Each is a placeholder wordmark, and its name says so.
 * A brand is its files in `public/brands/{id}/` and its theme in `app/_brands/{id}.css`.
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
