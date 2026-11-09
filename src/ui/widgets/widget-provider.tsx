"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";

export type WidgetLabels = {
  all: string;
  actions: string;
  columns: string;
  emptyTitle: string;
  errorTitle: string;
  loading: string;
  nextPage: string;
  noResults: string;
  /** Uses `{page}` and `{total}`. */
  pageOf: string;
  previousPage: string;
  retry: string;
  /** Uses `{count}`. */
  rowCount: string;
  rowsPerPage: string;
  search: string;
  selectAll: string;
  /** Uses `{count}`. */
  selectedCount: string;
  selectDates: string;
  selectRow: string;
  trendDown: string;
  trendFlat: string;
  trendUp: string;
  viewAsTable: string;
};

const DEFAULT_LABELS: WidgetLabels = {
  all: "All",
  actions: "Actions",
  columns: "Columns",
  emptyTitle: "Nothing to show",
  errorTitle: "Something went wrong",
  loading: "Loading",
  nextPage: "Next page",
  noResults: "No results.",
  pageOf: "Page {page} of {total}",
  previousPage: "Previous page",
  retry: "Try again",
  rowCount: "{count} rows",
  rowsPerPage: "Rows per page",
  search: "Search",
  selectAll: "Select all rows on this page",
  selectedCount: "{count} selected",
  selectDates: "Select dates",
  selectRow: "Select row",
  trendDown: "Down",
  trendFlat: "No change",
  trendUp: "Up",
  viewAsTable: "View as table",
};

export type WidgetProviderProps = {
  /** BCP 47 language tag used to format numbers and dates. Defaults to `en-US`. */
  locale?: string;
  /** IANA time zone used to format dates. Defaults to `UTC`, so server and browser output match. */
  timeZone?: string;
  labels?: Partial<WidgetLabels>;
  children: ReactNode;
};

type WidgetSettings = { locale: string; timeZone: string; labels: Partial<WidgetLabels> };

const DEFAULT_SETTINGS: WidgetSettings = { locale: "en-US", timeZone: "UTC", labels: {} };

const WidgetContext = createContext<WidgetSettings>(DEFAULT_SETTINGS);

/** Sets the locale, time zone and built-in text for every widget inside it. */
export function WidgetProvider({
  locale = DEFAULT_SETTINGS.locale,
  timeZone = DEFAULT_SETTINGS.timeZone,
  labels = DEFAULT_SETTINGS.labels,
  children,
}: WidgetProviderProps) {
  const value = useMemo(() => ({ locale, timeZone, labels }), [locale, timeZone, labels]);
  return <WidgetContext.Provider value={value}>{children}</WidgetContext.Provider>;
}

/** Replaces `{name}` placeholders in a label. */
export function fillLabel(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
}

/** Returns formatting helpers and labels. A widget's own `labels` take precedence over the provider's. */
export function useWidgetFormat(labels?: Partial<WidgetLabels>) {
  const settings = useContext(WidgetContext);
  return useMemo(() => {
    const number = new Intl.NumberFormat(settings.locale);
    const date = new Intl.DateTimeFormat(settings.locale, { dateStyle: "medium", timeZone: settings.timeZone });
    return {
      locale: settings.locale,
      timeZone: settings.timeZone,
      labels: { ...DEFAULT_LABELS, ...settings.labels, ...labels },
      formatNumber: (value: number) => number.format(value),
      formatDate: (value: Date) => date.format(value),
    };
  }, [settings, labels]);
}
