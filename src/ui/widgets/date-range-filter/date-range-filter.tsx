"use client";

import { useState } from "react";

import { Button } from "../../components/button";
import { Calendar } from "../../components/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/popover";
import { useWidgetFormat, type WidgetLabels } from "../widget-provider";

export type DateRangeValue = { from: Date; to?: Date | undefined };

export type DateRangeFilterProps = {
  value?: DateRangeValue;
  onChange?: (value: DateRangeValue | undefined) => void;
  presets?: { label: string; range: { from: Date; to: Date } }[];
  labels?: Partial<WidgetLabels>;
};

/** A date-range picker with optional presets, based on the upstream template's date range picker. */
export function DateRangeFilter({ value, onChange, presets, labels: labelOverrides }: DateRangeFilterProps) {
  const { labels, formatDate, timeZone } = useWidgetFormat(labelOverrides);
  const [open, setOpen] = useState(false);
  const [internal, setInternal] = useState<DateRangeValue | undefined>();
  const range = value ?? internal;

  const select = (next: DateRangeValue | undefined) => {
    if (!value) setInternal(next);
    onChange?.(next);
  };

  let label = labels.selectDates;
  if (range?.from) label = formatDate(range.from);
  if (range?.from && range.to) label = `${formatDate(range.from)} - ${formatDate(range.to)}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="font-normal">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex w-auto gap-2 overflow-hidden p-0" align="end">
        {presets && presets.length > 0 && (
          <div className="flex flex-col gap-1 border-r p-2">
            {presets.map((preset) => (
              <Button
                key={preset.label}
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => {
                  select(preset.range);
                  setOpen(false);
                }}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        )}
        <Calendar
          mode="range"
          timeZone={timeZone}
          {...(range?.from ? { defaultMonth: range.from } : {})}
          selected={range}
          onSelect={(next) => select(next?.from ? { from: next.from, to: next.to } : undefined)}
          numberOfMonths={2}
        />
      </PopoverContent>
    </Popover>
  );
}
