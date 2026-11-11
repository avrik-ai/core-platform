"use client";

/**
 * Above a read-only paid module's pages and settings tab (feature 009, FR-016): the module's reading actions still
 * work, and everything else is disabled until the license is renewed.
 */
import { LockIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "../../ui/index";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

export function ReadOnlyNotice(props: { label: string; lockedAt?: string | null; manageHref?: string | null }) {
  const locks = props.lockedAt ? dateFormat.format(new Date(props.lockedAt)) : null;
  return (
    <Alert data-testid="read-only-notice" className="mb-4">
      <LockIcon />
      <AlertTitle>{props.label} is read-only until the license is renewed</AlertTitle>
      <AlertDescription>
        <p>
          You can still open and export everything. Changes are turned off
          {locks ? `, and on ${locks} the module locks until it's renewed` : ""}. No data is deleted.
        </p>
        {props.manageHref ? (
          <a className="font-medium underline-offset-4 hover:underline" href={props.manageHref}>
            Renew in License and modules
          </a>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
