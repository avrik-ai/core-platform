"use client";

/** The shell's breadcrumbs (feature 007, FR-014): org › App › module or menu › page. Levels the person can't open are text. */
import { Fragment } from "react";

import Link from "next/link";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../../ui/index";

export type Crumb = { label: string; href?: string };

export function Breadcrumbs(props: { items: Crumb[] }) {
  if (props.items.length === 0) return null;
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {props.items.map((crumb, index) => {
          const last = index === props.items.length - 1;
          return (
            <Fragment key={`${crumb.label}-${index}`}>
              <BreadcrumbItem className="min-w-0">
                {last ? (
                  <BreadcrumbPage className="max-w-56 truncate" title={crumb.label}>
                    {crumb.label}
                  </BreadcrumbPage>
                ) : crumb.href ? (
                  <BreadcrumbLink asChild>
                    <Link prefetch={false} href={crumb.href} className="max-w-40 truncate" title={crumb.label}>
                      {crumb.label}
                    </Link>
                  </BreadcrumbLink>
                ) : (
                  <span className="text-muted-foreground max-w-40 truncate" title={crumb.label}>
                    {crumb.label}
                  </span>
                )}
              </BreadcrumbItem>
              {last ? null : <BreadcrumbSeparator />}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
