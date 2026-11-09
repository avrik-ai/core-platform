"use client";

import { useBrand } from "@avrik/core-platform/ui";

export function BrandName() {
  return <span data-testid="brand-name">{useBrand().name}</span>;
}
