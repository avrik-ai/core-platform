/** A product brand with every field (feature 007, contracts/brand.md). A theme definition, so literal colors are allowed. */
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const consumerBrand = defineBrand({
  name: "Consumer Console",
  tagline: "Reports for every team",
  logo: { light: "/brand/logo-light.svg", dark: "/brand/logo-dark.svg", mark: "/brand/logo-light.svg" },
  favicon: "/brand/logo-light.svg",
  fonts: { sans: "Inter", mono: "JetBrains Mono" },
  email: { fromName: "Consumer Console", footer: "Consumer Console, 1 Example Street", color: "#1d4ed8" },
  links: {
    docs: "https://docs.consumer.example",
    support: "/support",
    terms: "https://consumer.example/terms",
    privacy: "https://consumer.example/privacy",
    sales: "https://consumer.example/sales",
  },
  orgCustomization: true,
  backgrounds: { light: "#ffffff", dark: "#0a0a0a", sidebarLight: "#fafafa", sidebarDark: "#171717" },
});
