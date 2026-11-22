/** A second brand for the reference console (CONSOLE_BRAND=second), so tests can check every element follows it. */
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const secondBrand = defineBrand({
  name: "Second Product",
  tagline: "A second brand for the console tests",
  logo: { light: "/brand/second-logo.svg", dark: "/brand/second-logo-dark.svg", mark: "/brand/second-mark.svg" },
  favicon: "/brand/second-mark.svg",
  fonts: { sans: "Geist", mono: "Geist Mono" },
  email: { fromName: "Second Product", footer: "Second Product, the console's second brand", color: "#15803d" },
  links: {
    docs: "https://example.com/second/docs",
    support: "https://example.com/second/support",
    terms: "https://example.com/second/terms",
    privacy: "https://example.com/second/privacy",
  },
});
