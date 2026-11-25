/**
 * The shell's notice that some of the org's records were changed outside core-platform (docs/security.md), for people
 * who may read its audit log. It links to the alerts in the audit log; it goes away once they're resolved.
 */
import { ShieldAlertIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "../../ui/index";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });

export function TamperNotice(props: { count: number; latestAt: string; auditHref: string }) {
  return (
    <div className="px-4 pt-4 md:px-6" data-testid="tamper-notice">
      <Alert variant="destructive">
        <ShieldAlertIcon aria-hidden="true" />
        <AlertTitle>Some of this org's records were changed outside core-platform</AlertTitle>
        <AlertDescription>
          <p>
            Records that don't match what core-platform wrote grant nothing.{" "}
            {props.count === 1 ? "1 alert" : `${props.count} alerts`}, the latest on{" "}
            {dateFormat.format(new Date(props.latestAt))} UTC.{" "}
            <a className="underline underline-offset-4" href={props.auditHref}>
              See the alerts in the audit log
            </a>
            .
          </p>
        </AlertDescription>
      </Alert>
    </div>
  );
}
