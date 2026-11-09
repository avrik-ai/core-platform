import { catalog } from "../../../src/ui/catalog/index.ts";

export { catalog };

/** Reference screens with mock data. */
export const REFERENCE_SCREENS = [
  { id: "sign-in", path: "/screens/sign-in", hasData: false },
  { id: "users", path: "/screens/users", hasData: true },
  { id: "audit-log", path: "/screens/audit-log", hasData: true },
] as const;

export const SAMPLE_BRANDS = ["soft-pop", "tangerine"] as const;
