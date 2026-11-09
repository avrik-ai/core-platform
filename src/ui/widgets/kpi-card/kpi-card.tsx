"use client";

import type { ReactNode } from "react";

import { cn } from "cn";
import { MinusIcon, TrendingDownIcon, TrendingUpIcon } from "lucide-react";

import { Badge } from "../../components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/card";
import { useWidgetFormat } from "../widget-provider";
import { WidgetState, type WidgetStateProps } from "../widget-state";

export type KpiChange = {
  value: string;
  direction: "up" | "down" | "flat";
  /** Defaults to positive when up, negative when down, and neutral when flat. */
  sentiment?: "positive" | "negative" | "neutral";
};

export type KpiCardProps = WidgetStateProps & {
  label: string;
  /** Numbers are formatted with the provider's locale. `null` shows the empty state. */
  value: string | number | null;
  icon?: ReactNode;
  change?: KpiChange;
  footnote?: string;
};

const DIRECTION_ICONS = { up: TrendingUpIcon, down: TrendingDownIcon, flat: MinusIcon };
const DEFAULT_SENTIMENT = { up: "positive", down: "negative", flat: "neutral" } as const;

/** A key number with an optional comparison, based on the upstream template's metric cards. */
export function KpiCard({
  label,
  value,
  icon,
  change,
  footnote,
  status,
  errorMessage,
  onRetry,
  emptyMessage,
  labels: labelOverrides,
}: KpiCardProps) {
  const { labels, formatNumber } = useWidgetFormat(labelOverrides);
  const Direction = change && DIRECTION_ICONS[change.direction];
  const sentiment = change && (change.sentiment ?? DEFAULT_SENTIMENT[change.direction]);
  const directionText =
    change && { up: labels.trendUp, down: labels.trendDown, flat: labels.trendFlat }[change.direction];

  return (
    <Card data-slot="kpi-card" className="shadow-xs">
      <CardHeader>
        {icon && (
          <CardTitle>
            <div className="bg-muted text-muted-foreground flex size-7 items-center justify-center rounded-lg border">
              {icon}
            </div>
          </CardTitle>
        )}
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <WidgetState
          isEmpty={value === null}
          {...(status ? { status } : {})}
          {...(errorMessage ? { errorMessage } : {})}
          {...(onRetry ? { onRetry } : {})}
          {...(emptyMessage ? { emptyMessage } : {})}
          {...(labelOverrides ? { labels: labelOverrides } : {})}
        >
          <div className="flex flex-wrap items-center gap-2">
            <div data-testid="kpi-value" className="text-3xl leading-none font-medium tracking-tight tabular-nums">
              {typeof value === "number" ? formatNumber(value) : value}
            </div>
            {change && Direction && (
              <Badge
                variant={sentiment === "negative" ? "destructive" : "secondary"}
                className={cn(sentiment === "positive" && "bg-success text-success-foreground")}
              >
                <Direction className="size-3" />
                <span className="sr-only">{directionText}</span>
                {change.value}
              </Badge>
            )}
          </div>
          {footnote && <p className="text-muted-foreground text-sm">{footnote}</p>}
        </WidgetState>
      </CardContent>
    </Card>
  );
}
