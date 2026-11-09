"use client";

import { type ReactNode, useState } from "react";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, XAxis } from "recharts";

import { Button } from "../../components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "../../components/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/table";
import { useWidgetFormat } from "../widget-provider";
import { WidgetState, type WidgetStateProps } from "../widget-state";

const CHART_TOKEN_COUNT = 5;

/** Series use `--chart-1` to `--chart-5` in order, then repeat. */
export function seriesColor(index: number): string {
  return `var(--chart-${(index % CHART_TOKEN_COUNT) + 1})`;
}

export type ChartSeries = { key: string; label: string };

export type ChartCardProps = WidgetStateProps & {
  title: string;
  description?: string;
  /** Shown in the header, such as a `DateRangeFilter`. */
  action?: ReactNode;
  type: "line" | "area" | "bar" | "donut";
  data: Record<string, string | number | null>[];
  xKey: string;
  series: ChartSeries[];
  /** Defaults to number formatting with the provider's locale. */
  formatValue?: (value: number) => string;
};

function renderChart({ type, data, xKey, series }: Pick<ChartCardProps, "type" | "data" | "xKey" | "series">) {
  const showDots = data.length === 1;
  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey={xKey} tickLine={false} axisLine={false} tickMargin={8} />
      <ChartTooltip content={<ChartTooltipContent />} />
      {series.length > 1 && <ChartLegend content={<ChartLegendContent />} />}
    </>
  );

  if (type === "donut") {
    const first = series[0];
    return (
      <PieChart accessibilityLayer>
        <ChartTooltip content={<ChartTooltipContent nameKey={xKey} hideLabel />} />
        <Pie data={data} dataKey={first?.key ?? ""} nameKey={xKey} innerRadius="55%">
          {data.map((row, index) => (
            <Cell key={String(row[xKey])} fill={seriesColor(index)} />
          ))}
        </Pie>
      </PieChart>
    );
  }
  if (type === "bar") {
    return (
      <BarChart accessibilityLayer data={data}>
        {axes}
        {series.map(({ key }) => (
          <Bar key={key} dataKey={key} fill={`var(--color-${key})`} radius={4} />
        ))}
      </BarChart>
    );
  }
  if (type === "area") {
    return (
      <AreaChart accessibilityLayer data={data}>
        {axes}
        {series.map(({ key }) => (
          <Area
            key={key}
            dataKey={key}
            type="monotone"
            stroke={`var(--color-${key})`}
            fill={`var(--color-${key})`}
            fillOpacity={0.2}
            dot={showDots}
          />
        ))}
      </AreaChart>
    );
  }
  return (
    <LineChart accessibilityLayer data={data}>
      {axes}
      {series.map(({ key }) => (
        <Line key={key} dataKey={key} type="monotone" stroke={`var(--color-${key})`} strokeWidth={2} dot={showDots} />
      ))}
    </LineChart>
  );
}

/** A titled chart with a table view of the same values, for keyboard and screen-reader users (FR-019). */
export function ChartCard({
  title,
  description,
  action,
  type,
  data,
  xKey,
  series,
  formatValue,
  status,
  errorMessage,
  onRetry,
  emptyMessage,
  labels: labelOverrides,
}: ChartCardProps) {
  const { labels, formatNumber } = useWidgetFormat(labelOverrides);
  const [showTable, setShowTable] = useState(false);
  const format = formatValue ?? formatNumber;

  const hasValues = data.some((row) => series.some(({ key }) => typeof row[key] === "number"));
  const config: ChartConfig =
    type === "donut"
      ? Object.fromEntries(
          data.map((row, index) => [String(row[xKey]), { label: String(row[xKey]), color: seriesColor(index) }]),
        )
      : Object.fromEntries(series.map(({ key, label }, index) => [key, { label, color: seriesColor(index) }]));
  const isReady = status !== "loading" && status !== "error" && hasValues;

  return (
    <Card data-slot="chart-card" className="shadow-xs">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {(action || isReady) && (
          <CardAction className="flex flex-wrap items-center gap-2">
            {action}
            {isReady && (
              <Button
                variant="outline"
                size="sm"
                aria-pressed={showTable}
                onClick={() => setShowTable((value) => !value)}
              >
                {labels.viewAsTable}
              </Button>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        <WidgetState
          isEmpty={!hasValues}
          {...(status ? { status } : {})}
          {...(errorMessage ? { errorMessage } : {})}
          {...(onRetry ? { onRetry } : {})}
          {...(emptyMessage ? { emptyMessage } : {})}
          {...(labelOverrides ? { labels: labelOverrides } : {})}
        >
          {showTable ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{xKey}</TableHead>
                  {series.map(({ key, label }) => (
                    <TableHead key={key} className="text-right">
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((row) => (
                  <TableRow key={String(row[xKey])}>
                    <TableCell>{row[xKey]}</TableCell>
                    {series.map(({ key }) => {
                      const value = row[key];
                      return (
                        <TableCell key={key} className="text-right tabular-nums">
                          {typeof value === "number" ? format(value) : value}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <ChartContainer config={config} className="h-64 w-full" role="img" aria-label={title}>
              {renderChart({ type, data, xKey, series })}
            </ChartContainer>
          )}
        </WidgetState>
      </CardContent>
    </Card>
  );
}
