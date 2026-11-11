"use client";

/**
 * A paid module that isn't usable here (feature 009, research R13): an entitlement state, not an authorization denial
 * (constitution Principle VI). It replaces feature 007's "not included" page and shows none of the module's content.
 *
 * - `upgrade`: the org hasn't licensed the module (FR-020, FR-021). The module's own text and link, otherwise the
 *   brand's sales link, otherwise "Ask your org's admins".
 * - `renew`: the license has ended (FR-023). The data is kept.
 * - `no-seat`: the module has a seat limit and the person has no seat (FR-032). Names up to 5 Org Owners.
 * - `over-limit`: the App is past a lowered App limit (FR-034).
 *
 * People who may manage the license also get a link to License and modules (FR-022). 007's
 * `data-testid="module-not-included"` stays, with `data-variant`.
 */
import { ArmchairIcon, LayersIcon, PackageIcon, TimerOffIcon } from "lucide-react";

import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../ui/index";

export type ModuleUnavailableVariant = "upgrade" | "renew" | "no-seat" | "over-limit";

export type ModuleUnavailableScreenProps = {
  module: string;
  label: string;
  variant?: ModuleUnavailableVariant;
  /** The module's description, shown on the upgrade screen. */
  description?: string;
  /** The module's `upgrade` declaration. */
  upgrade?: { text?: string; href?: string; label?: string };
  /** The brand's `links.sales`, used when the module gives no link. */
  salesHref?: string;
  /** The License and modules page, for people with `platform:license:manage`. */
  manageHref?: string | null;
  /** When the license ended, for the renewal screen (ISO). */
  endedAt?: string | null;
  /** Who can assign a seat, or help: the org's owners. Up to 5 are named. */
  admins?: { name: string }[];
};

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

function names(admins: { name: string }[] | undefined): string | null {
  const list = (admins ?? []).slice(0, 5).map((admin) => admin.name);
  if (list.length === 0) return null;
  if (list.length === 1) return list[0] as string;
  return `${list.slice(0, -1).join(", ")} or ${list.at(-1)}`;
}

export function ModuleUnavailableScreen(props: ModuleUnavailableScreenProps) {
  const variant = props.variant ?? "upgrade";
  const { label } = props;
  const people = names(props.admins);
  const href = props.upgrade?.href ?? props.salesHref;
  const linkLabel = props.upgrade?.label ?? "Learn more";
  const external = href !== undefined && /^https:\/\//.test(href);
  const ended = props.endedAt ? dateFormat.format(new Date(props.endedAt)) : null;

  const content = {
    upgrade: {
      icon: <PackageIcon />,
      title: `${label} isn't included in your org's plan`,
      text: [
        props.description,
        props.upgrade?.text,
        href ? null : `Ask ${people ?? "your org's admins"} about adding ${label}.`,
      ],
    },
    renew: {
      icon: <TimerOffIcon />,
      title: `The ${label} license has ended`,
      text: [
        ended ? `The license ended on ${ended}.` : "The license has ended.",
        `Your ${label} data is kept, and nothing has been deleted.`,
        href
          ? `Renew the license to use ${label} again.`
          : `Ask ${people ?? "your org's admins"} to renew the license.`,
      ],
    },
    "no-seat": {
      icon: <ArmchairIcon />,
      title: `You don't have a seat for ${label}`,
      text: [
        `Your org's license limits how many people can use ${label}.`,
        people ? `Ask ${people} to assign you a seat.` : "Ask your org's owners to assign you a seat.",
      ],
    },
    "over-limit": {
      icon: <LayersIcon />,
      title: `${label} is over its App limit in this App`,
      text: [
        `Your org's license allows ${label} in fewer Apps than it's on.`,
        "An Org Owner can turn it off in another App, or add Apps to the license.",
      ],
    },
  }[variant];
  const showSales = href !== undefined && (variant === "upgrade" || variant === "renew");

  return (
    <Empty data-testid="module-not-included" data-module={props.module} data-variant={variant}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{content.icon}</EmptyMedia>
        <EmptyTitle>{content.title}</EmptyTitle>
        {content.text
          .filter((line): line is string => Boolean(line))
          .map((line) => (
            <EmptyDescription key={line}>{line}</EmptyDescription>
          ))}
      </EmptyHeader>
      {showSales || props.manageHref ? (
        <EmptyContent>
          <div className="flex flex-wrap justify-center gap-2">
            {showSales ? (
              <Button asChild size="sm">
                <a href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
                  {linkLabel}
                </a>
              </Button>
            ) : null}
            {props.manageHref ? (
              <Button asChild size="sm" variant="outline">
                <a href={props.manageHref}>Manage license</a>
              </Button>
            ) : null}
          </div>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/**
 * Feature 007's "Not included in your org's plan" page.
 *
 * @deprecated Use `ModuleUnavailableScreen`, which this renders with the `upgrade` variant.
 */
export function ModuleNotIncludedScreen(props: { module: string; label: string; admins?: { name: string }[] }) {
  return <ModuleUnavailableScreen {...props} variant="upgrade" />;
}
