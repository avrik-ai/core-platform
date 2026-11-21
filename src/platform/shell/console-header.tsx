"use client";

/** The console's header (feature 007, research R11), following the upstream template's dashboard header. */
import type { ReactNode } from "react";

import { Separator, SidebarTrigger } from "../../ui/index";

export function ConsoleHeader(props: { breadcrumbs?: ReactNode; palette?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="bg-background sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b">
      <div className="flex w-full min-w-0 items-center justify-between gap-2 px-4 lg:px-6">
        <div className="flex min-w-0 items-center gap-1 lg:gap-2">
          <SidebarTrigger className="-ml-1" aria-label="Toggle the sidebar" />
          <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
          {props.breadcrumbs}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {props.palette ? (
            <div key="palette" className="contents">
              {props.palette}
            </div>
          ) : null}
          {props.actions ? (
            <div key="actions" className="contents">
              {props.actions}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
