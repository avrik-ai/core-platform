"use client";

import { useSearchParams } from "next/navigation";

export const PREVIEW_STATES = ["normal", "loading", "empty", "error"] as const;

export type PreviewState = (typeof PREVIEW_STATES)[number];

export function parsePreviewState(value: string | null): PreviewState {
  return PREVIEW_STATES.includes(value as PreviewState) ? (value as PreviewState) : "normal";
}

/** The view a data reference screen shows. A missing or unknown value means `normal`. */
export function usePreviewState(): PreviewState {
  return parsePreviewState(useSearchParams().get("state"));
}
