"use client";

import { useRouter } from "next/navigation";

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@avrik-ai/core-platform/ui";

import { PLAYGROUND_BRAND_IDS, playgroundBrands } from "../../_brands/index";

const DEFAULT_VALUE = "default";
const ONE_YEAR = 60 * 60 * 24 * 365;

/** Sets a cookie in the browser, then re-renders on the server. There's no server action here (FR-035). */
export function BrandSwitcher({ brandId }: { brandId: string | undefined }) {
  const router = useRouter();

  const change = (value: string) => {
    // biome-ignore lint/suspicious/noDocumentCookie: a client-only preference, read by the root layout.
    document.cookie =
      value === DEFAULT_VALUE
        ? "playground_brand=; path=/; max-age=0"
        : `playground_brand=${value}; path=/; max-age=${ONE_YEAR}; samesite=lax`;
    router.refresh();
  };

  return (
    <Select value={brandId ?? DEFAULT_VALUE} onValueChange={change}>
      <SelectTrigger size="sm" aria-label="Brand">
        <span className="text-muted-foreground">Brand:</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        <SelectGroup>
          <SelectItem value={DEFAULT_VALUE}>Default</SelectItem>
          {PLAYGROUND_BRAND_IDS.map((id) => (
            <SelectItem key={id} value={id}>
              {playgroundBrands[id].name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
