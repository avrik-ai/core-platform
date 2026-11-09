"use client";

import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "../components/alert";
import { Button } from "../components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/empty";
import { Skeleton } from "../components/skeleton";
import { useWidgetFormat, type WidgetLabels } from "./widget-provider";

export type WidgetStatus = "ready" | "loading" | "error";

export type WidgetStateProps = {
  status?: WidgetStatus;
  errorMessage?: string;
  /** The retry control appears only when this is set. */
  onRetry?: () => void;
  emptyMessage?: string;
  labels?: Partial<WidgetLabels>;
};

type WidgetStateViewProps = WidgetStateProps & {
  /** Whether a ready widget has no data to show. */
  isEmpty?: boolean;
  children: ReactNode;
};

/** Shows a widget's content, or its distinct loading, empty or error state (FR-020). */
export function WidgetState({
  status = "ready",
  isEmpty = false,
  errorMessage,
  onRetry,
  emptyMessage,
  labels: labelOverrides,
  children,
}: WidgetStateViewProps) {
  const { labels } = useWidgetFormat(labelOverrides);

  if (status === "loading") {
    return (
      <div role="status" aria-label={labels.loading} data-widget-state="loading" className="flex flex-col gap-2 py-2">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  if (status === "error") {
    return (
      <Alert variant="destructive" data-widget-state="error" role="alert">
        <AlertTitle>{labels.errorTitle}</AlertTitle>
        {errorMessage && <AlertDescription>{errorMessage}</AlertDescription>}
        {onRetry && (
          <div className="col-start-2 mt-2">
            <Button size="sm" variant="outline" onClick={onRetry}>
              {labels.retry}
            </Button>
          </div>
        )}
      </Alert>
    );
  }

  if (isEmpty) {
    return (
      <Empty data-widget-state="empty" className="p-6">
        <EmptyHeader>
          <EmptyTitle>{labels.emptyTitle}</EmptyTitle>
          <EmptyDescription>{emptyMessage ?? labels.noResults}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return <>{children}</>;
}
