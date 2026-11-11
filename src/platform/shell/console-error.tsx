"use client";

/**
 * The shell's error state (feature 007, FR-025): a product's `app/[[...path]]/error.tsx` re-exports it. It renders in
 * the content area, below the shell's layout, so an error in one module's page leaves the shell and other modules working.
 */
import { AlertTriangleIcon } from "lucide-react";

import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../ui/index";

export function ConsoleError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Empty role="alert" data-testid="console-error">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <AlertTriangleIcon />
        </EmptyMedia>
        <EmptyTitle>This page couldn't be shown</EmptyTitle>
        <EmptyDescription>
          Something went wrong on our side. Try again, or open another page from the sidebar.
          {props.error.digest ? ` Reference: ${props.error.digest}` : ""}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={props.reset}>Try again</Button>
      </EmptyContent>
    </Empty>
  );
}
