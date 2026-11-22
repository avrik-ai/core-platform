/** The reference console's brand (feature 007). A theme definition, so literal colors are allowed here (check-tokens). */
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const exampleBrand = defineBrand({
  name: "Example Console",
  tagline: "The core-platform reference console",
  logo: { light: "/brand/logo.svg", dark: "/brand/logo-dark.svg", mark: "/brand/mark.svg" },
  favicon: "/brand/mark.svg",
  fonts: { sans: "Geist", mono: "Geist Mono" },
  email: { fromName: "Example Console", footer: "The core-platform reference console" },
  links: {
    docs: "https://github.com/avrik-ai/core-platform/blob/main/docs/console.md",
    support: "https://github.com/avrik-ai/core-platform/issues",
  },
  orgCustomization: true,
});
