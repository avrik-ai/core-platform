/** The product's brand (docs/console.md, section 5). A theme definition, so literal colors are allowed here. */
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const productBrand = defineBrand({
  name: "Example Product",
  tagline: "A product built on core-platform",
  logo: { light: "/brand/logo.svg", dark: "/brand/logo-dark.svg", mark: "/brand/mark.svg" },
  favicon: "/brand/mark.svg",
  email: { fromName: "Example Product", footer: "Example Product, built on core-platform" },
  links: {
    docs: "https://github.com/avrik-ai/core-platform/blob/main/docs/products.md",
    support: "https://github.com/avrik-ai/core-platform/issues",
  },
});
