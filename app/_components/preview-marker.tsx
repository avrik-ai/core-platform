"use client";

import { usePathname, useRouter } from "next/navigation";

import { Badge, ToggleGroup, ToggleGroupItem } from "@avrik-ai/core-platform/ui";

import { PREVIEW_STATES, type PreviewState, usePreviewState } from "./use-preview-state";

const STATE_LABELS: Record<PreviewState, string> = {
  normal: "Normal",
  loading: "Loading",
  empty: "Empty",
  error: "Error",
};

function StateControl() {
  const state = usePreviewState();
  const router = useRouter();
  const pathname = usePathname();

  return (
    <ToggleGroup
      type="single"
      size="sm"
      variant="outline"
      role="group"
      aria-label="Preview state"
      value={state}
      onValueChange={(value) => {
        if (!value) return;
        router.replace(value === "normal" ? pathname : `${pathname}?state=${value}`, { scroll: false });
      }}
    >
      {PREVIEW_STATES.map((value) => (
        <ToggleGroupItem key={value} value={value} role="radio" aria-checked={state === value}>
          {STATE_LABELS[value]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Marks a screen as a mock-data preview (FR-032). Data screens also get the state control (FR-031). */
export function PreviewMarker({ showStates = false }: { showStates?: boolean }) {
  return (
    <div data-testid="preview-marker" className="flex flex-wrap items-center gap-2">
      <Badge variant="outline">Mock data preview</Badge>
      {showStates && <StateControl />}
    </div>
  );
}
