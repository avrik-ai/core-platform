"use client";

import type { ReactNode } from "react";

import { LoadError, Loading } from "../directory/parts";

/** A loaded list: the error with a retry, loading while it first loads, `empty` when it has nothing, or the items. */
export function Listed<T>(props: {
  loaded: { status: "loading" | "ready" | "error"; data?: T[]; error?: string; reload: () => void };
  loading: string;
  empty: ReactNode;
  children: (items: T[]) => ReactNode;
}) {
  const { loaded } = props;
  if (loaded.status === "error") return <LoadError message={loaded.error ?? ""} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading label={props.loading} />;
  if (loaded.data.length === 0) return props.empty;
  return props.children(loaded.data);
}
