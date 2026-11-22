"use client";

import { useBrand } from "@avrik-ai/core-platform/ui";

export function BrandName() {
  return <span data-testid="brand-name">{useBrand().name}</span>;
}
