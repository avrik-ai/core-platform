import type { ReactNode } from "react";

import type { WidgetLabels } from "../widget-provider";
import type { WidgetStateProps } from "../widget-state";

export type DataTableFilter = {
  /** Defaults to the column's header. */
  label?: string;
  options: { label: string; value: string }[];
};

export type DataTableColumn<TRow> = {
  id: string;
  header: string;
  accessor: (row: TRow) => unknown;
  cell?: (row: TRow) => ReactNode;
  align?: "start" | "end";
  /** Tabular numbers, end aligned. */
  numeric?: boolean;
  sortable?: boolean;
  /** Defaults to true. */
  hideable?: boolean;
  /** Adds a single-select filter for this column. */
  filter?: DataTableFilter;
};

export type DataTableState = {
  pageIndex: number;
  pageSize: number;
  sort: { columnId: string; direction: "asc" | "desc" } | null;
  search: string;
  /** Column id to selected value. */
  filters: Record<string, string>;
};

type DataTableBaseProps<TRow> = WidgetStateProps & {
  columns: DataTableColumn<TRow>[];
  getRowId: (row: TRow) => string;
  /** The table's accessible name. */
  caption: string;
  selectable?: boolean;
  onSelectionChange?: (ids: string[]) => void;
  rowActions?: (row: TRow) => ReactNode;
  /** Product controls, shown next to search and the column controls. */
  toolbar?: ReactNode;
  /** Hides the built-in search, for tables whose search runs on the server through `toolbar`. */
  hideSearch?: boolean;
  /** Defaults to [25, 50, 100]. */
  pageSizes?: number[];
  labels?: Partial<WidgetLabels>;
};

export type DataTableClientProps<TRow> = DataTableBaseProps<TRow> & {
  mode?: "client";
  rows: TRow[];
};

/** For products that scope and check each page on the server. The table never sorts or filters locally. */
export type DataTableServerProps<TRow> = DataTableBaseProps<TRow> & {
  mode: "server";
  /** The current page only. */
  rows: TRow[];
  rowCount: number;
  state: DataTableState;
  onStateChange: (state: DataTableState) => void;
};

export type DataTableProps<TRow> = DataTableClientProps<TRow> | DataTableServerProps<TRow>;
