"use client";

import { createContext, type ReactNode, useContext } from "react";

import type { Brand } from "./define-brand";

const DEFAULT_BRAND: Brand = { name: "core-platform" };

const BrandContext = createContext<Brand>(DEFAULT_BRAND);

export function BrandProvider({ brand = DEFAULT_BRAND, children }: { brand?: Brand; children: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

/** Returns the current brand, or the platform default outside a `BrandProvider`. */
export function useBrand(): Brand {
  return useContext(BrandContext);
}
