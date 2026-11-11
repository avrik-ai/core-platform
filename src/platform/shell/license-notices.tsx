"use client";

/**
 * The shell's license notices (feature 009, FR-024), for people who manage the license: a module expiring, in grace
 * or read-only, with the next stage's date; a module over a limit; members waiting for seats; and keys that fail
 * verification. Each links to License and modules.
 */
import { AlertTriangleIcon, InfoIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "../../ui/index";

export type LicenseNoticeItem =
  | { kind: "expiring" | "grace" | "read-only"; module: string; label: string; at: string }
  | { kind: "over-seat-limit" | "over-app-limit" | "waiting-for-seats"; module: string; label: string; count: number }
  | { kind: "invalid-key"; scope: "org" | "installation"; reason: string };

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });
const date = (iso: string) => dateFormat.format(new Date(iso));
const people = (count: number) => (count === 1 ? "1 person" : `${count} people`);

function text(notice: LicenseNoticeItem): { title: string; detail: string; warn: boolean } {
  switch (notice.kind) {
    case "expiring":
      return {
        title: `The ${notice.label} license ends on ${date(notice.at)}`,
        detail: "Renew it to keep using it.",
        warn: false,
      };
    case "grace":
      return {
        title: `The ${notice.label} license has ended`,
        detail: `It keeps working until ${date(notice.at)}, then becomes read-only. Renew it to keep using it.`,
        warn: true,
      };
    case "read-only":
      return {
        title: `${notice.label} is read-only`,
        detail: `It locks on ${date(notice.at)} until the license is renewed. No data is deleted.`,
        warn: true,
      };
    case "over-seat-limit":
      return {
        title: `${notice.label} has more seats assigned than its license allows`,
        detail: `${people(notice.count)} can't use it until seats are released or the license adds seats.`,
        warn: true,
      };
    case "over-app-limit":
      return {
        title: `${notice.label} is on in more Apps than its license allows`,
        detail: `It's unavailable in ${notice.count === 1 ? "1 App" : `${notice.count} Apps`} until it's turned off elsewhere or the license adds Apps.`,
        warn: true,
      };
    case "waiting-for-seats":
      return {
        title: `${people(notice.count)} can't use ${notice.label} without a seat`,
        detail: "Assign seats, or release unused ones.",
        warn: false,
      };
    case "invalid-key":
      return {
        title:
          notice.scope === "org"
            ? "The org's license key isn't valid here"
            : "The installation's license key isn't valid here",
        detail: `It was refused as ${notice.reason}, so it doesn't count. Add a valid key.`,
        warn: true,
      };
  }
}

export function LicenseNotices(props: { notices: LicenseNoticeItem[]; manageHref: string }) {
  if (props.notices.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 px-4 pt-4 md:px-6" data-testid="license-notices">
      {props.notices.map((notice) => {
        const { title, detail, warn } = text(notice);
        const key =
          notice.kind === "invalid-key" ? `${notice.kind}:${notice.scope}` : `${notice.kind}:${notice.module}`;
        return (
          <Alert key={key} variant={warn ? "destructive" : "default"} data-kind={notice.kind}>
            {warn ? <AlertTriangleIcon /> : <InfoIcon />}
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>
              <p>
                {detail}{" "}
                <a className="font-medium underline-offset-4 hover:underline" href={props.manageHref}>
                  License and modules
                </a>
              </p>
            </AlertDescription>
          </Alert>
        );
      })}
    </div>
  );
}
