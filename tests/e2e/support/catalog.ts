import { catalog } from "../../../src/ui/catalog/index.ts";

export { catalog };

/** Reference screens with mock data. */
export const REFERENCE_SCREENS = [
  { id: "sign-in", path: "/screens/sign-in", hasData: false },
  { id: "users", path: "/screens/users", hasData: true },
  { id: "audit-log", path: "/screens/audit-log", hasData: true },
] as const;

/** The product brands in the playground's brand switcher (feature 007, research R17). */
export const PLAYGROUND_BRANDS = ["studio", "cloudops", "insights", "forecast", "compliance"] as const;

/** Every brand the playground shows: the platform default (no cookie) and the product brands. */
export const ALL_BRANDS = ["default", ...PLAYGROUND_BRANDS] as const;
