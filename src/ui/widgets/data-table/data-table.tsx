"use client";

import { type MouseEvent, useMemo, useState } from "react";

import { type ColumnDef, type RowData, type RowSelectionState, useTable } from "@tanstack/react-table";
import { cn } from "cn";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, Columns3Icon, SearchIcon } from "lucide-react";

import { Button } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/input-group";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "../../components/pagination";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "../../components/select";
import { Separator } from "../../components/separator";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/table";
import { fillLabel, useWidgetFormat } from "../widget-provider";
import { WidgetState } from "../widget-state";
import { type DataTableFeatures, dataTableFeatures } from "./features";
import type { DataTableProps, DataTableState } from "./types";

const SELECT_COLUMN = "__select";
const ACTIONS_COLUMN = "__actions";
const ALL_VALUE = "__all";
const DEFAULT_PAGE_SIZES = [25, 50, 100];
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

function getPageNumbers(currentPage: number, pageCount: number) {
  if (pageCount <= 3) return Array.from({ length: pageCount }, (_, index) => index + 1);
  if (currentPage <= 2) return [1, 2, 3];
  if (currentPage >= pageCount - 1) return [pageCount - 2, pageCount - 1, pageCount];
  return [currentPage - 1, currentPage, currentPage + 1];
}

function nextSort(current: DataTableState["sort"], columnId: string): DataTableState["sort"] {
  if (current?.columnId !== columnId) return { columnId, direction: "asc" };
  return current.direction === "asc" ? { columnId, direction: "desc" } : null;
}

export function DataTable<TRow>(props: DataTableProps<TRow>) {
  const {
    columns,
    getRowId,
    caption,
    rows,
    selectable = false,
    onSelectionChange,
    rowActions,
    toolbar,
    pageSizes = DEFAULT_PAGE_SIZES,
    status,
    errorMessage,
    onRetry,
    emptyMessage,
    labels: labelOverrides,
  } = props;
  const isServer = props.mode === "server";
  const { labels, formatNumber, formatDate } = useWidgetFormat(labelOverrides);

  const [clientState, setClientState] = useState<DataTableState>({
    pageIndex: 0,
    pageSize: pageSizes[0] ?? DEFAULT_PAGE_SIZES[0] ?? 25,
    sort: null,
    search: "",
    filters: {},
  });
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const state = isServer ? props.state : clientState;
  const update = (patch: Partial<DataTableState>) => {
    const next = { ...state, ...patch };
    if (isServer) props.onStateChange(next);
    else setClientState(next);
  };

  const formatValue = (value: unknown) => {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return formatNumber(value);
    if (value instanceof Date) return formatDate(value);
    return String(value);
  };

  const columnDefs = useMemo<ColumnDef<DataTableFeatures, RowData, unknown>[]>(
    () => [
      ...(selectable ? [{ id: SELECT_COLUMN, enableHiding: false, enableSorting: false }] : []),
      ...columns.map((column) => ({
        id: column.id,
        accessorFn: (row: RowData) => column.accessor(row as TRow),
        header: column.header,
        enableHiding: column.hideable ?? true,
        enableSorting: column.sortable ?? false,
        ...(column.filter ? { filterFn: "equalsString" as const } : {}),
      })),
      ...(rowActions ? [{ id: ACTIONS_COLUMN, enableHiding: false, enableSorting: false }] : []),
    ],
    [columns, selectable, rowActions],
  );

  const columnFilters = useMemo(
    () => Object.entries(state.filters).map(([id, value]) => ({ id, value })),
    [state.filters],
  );
  const sorting = useMemo(
    () => (state.sort ? [{ id: state.sort.columnId, desc: state.sort.direction === "desc" }] : []),
    [state.sort],
  );

  const table = useTable({
    features: dataTableFeatures,
    // TanStack's row constraint stays inside this file, so public types don't depend on it (research R12).
    data: rows as RowData[],
    columns: columnDefs,
    getRowId: (row) => getRowId(row as TRow),
    state: {
      sorting,
      columnFilters,
      globalFilter: state.search,
      columnVisibility,
      rowSelection,
      pagination: { pageIndex: state.pageIndex, pageSize: state.pageSize },
    },
    autoResetPageIndex: false,
    enableRowSelection: selectable,
    globalFilterFn: "includesString",
    getColumnCanGlobalFilter: () => true,
    onRowSelectionChange: (updater) => {
      const next = typeof updater === "function" ? updater(rowSelection) : updater;
      setRowSelection(next);
      onSelectionChange?.(Object.keys(next).filter((id) => next[id]));
    },
    ...(isServer
      ? { manualPagination: true, manualSorting: true, manualFiltering: true, rowCount: props.rowCount }
      : {}),
  });

  const total = isServer ? props.rowCount : table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(Math.ceil(total / state.pageSize), 1);
  const currentPage = Math.min(state.pageIndex + 1, pageCount);
  const pageNumbers = getPageNumbers(currentPage, pageCount);
  const canGoBack = currentPage > 1;
  const canGoForward = currentPage < pageCount;
  const visibleRows = table.getRowModel().rows;
  const selectedCount = Object.values(rowSelection).filter(Boolean).length;
  const columnById = new Map(columns.map((column) => [column.id, column]));
  const hideableColumns = columns.filter((column) => column.hideable ?? true);

  const goToPage = (event: MouseEvent<HTMLAnchorElement>, page: number) => {
    event.preventDefault();
    if (page >= 1 && page <= pageCount) update({ pageIndex: page - 1 });
  };

  return (
    <div data-slot="data-table" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {props.hideSearch ? null : (
          <InputGroup className="h-7 w-full md:w-64">
            <InputGroupAddon align="inline-start">
              <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              className="h-7"
              aria-label={labels.search}
              placeholder={labels.search}
              value={state.search}
              onChange={(event) => update({ search: event.target.value, pageIndex: 0 })}
            />
          </InputGroup>
        )}

        {columns.flatMap((column) => {
          if (!column.filter) return [];
          const filterLabel = column.filter.label ?? column.header;
          return (
            <Select
              key={column.id}
              value={state.filters[column.id] ?? ALL_VALUE}
              onValueChange={(value) => {
                const { [column.id]: _removed, ...rest } = state.filters;
                update({ filters: value === ALL_VALUE ? rest : { ...rest, [column.id]: value }, pageIndex: 0 });
              }}
            >
              <SelectTrigger size="sm" aria-label={filterLabel}>
                <span className="text-muted-foreground">{filterLabel}:</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectGroup>
                  <SelectItem value={ALL_VALUE}>{labels.all}</SelectItem>
                  {column.filter.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          );
        })}

        {toolbar}

        <div className="ml-auto flex items-center gap-2">
          {selectable && (
            <span className="text-muted-foreground text-sm tabular-nums">
              {fillLabel(labels.selectedCount, { count: formatNumber(selectedCount) })}
            </span>
          )}
          {hideableColumns.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  <Columns3Icon data-icon="inline-start" />
                  {labels.columns}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  {hideableColumns.map((column) => (
                    <DropdownMenuCheckboxItem
                      key={column.id}
                      checked={columnVisibility[column.id] !== false}
                      onCheckedChange={(checked) =>
                        setColumnVisibility((current) => ({ ...current, [column.id]: checked }))
                      }
                    >
                      {column.header}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <WidgetState
        isEmpty={status !== "loading" && status !== "error" && visibleRows.length === 0}
        {...(status ? { status } : {})}
        {...(errorMessage ? { errorMessage } : {})}
        {...(onRetry ? { onRetry } : {})}
        {...(emptyMessage ? { emptyMessage } : {})}
        {...(labelOverrides ? { labels: labelOverrides } : {})}
      >
        {/* A scroll container of its own, because a sticky header can't hold against an ancestor's overflow. */}
        <section
          data-slot="data-table-scroll"
          aria-label={caption}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be reachable by keyboard.
          tabIndex={0}
          className="max-h-[75dvh] overflow-auto rounded-lg border"
        >
          <table data-slot="table" className="w-full caption-bottom text-sm">
            <caption className="sr-only">{caption}</caption>
            <TableHeader className="bg-card sticky top-0 z-10">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="hover:bg-transparent">
                  {headerGroup.headers.map((header) => {
                    const id = header.column.id;
                    const column = columnById.get(id);
                    if (id === SELECT_COLUMN) {
                      return (
                        <TableHead key={id} className="h-8 w-8 px-3">
                          <Checkbox
                            aria-label={labels.selectAll}
                            checked={table.getIsAllPageRowsSelected()}
                            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(Boolean(checked))}
                          />
                        </TableHead>
                      );
                    }
                    if (id === ACTIONS_COLUMN) {
                      return (
                        <TableHead key={id} className="h-8 w-8 px-3">
                          <span className="sr-only">{labels.actions}</span>
                        </TableHead>
                      );
                    }
                    if (!column) return null;
                    const endAligned = column.numeric || column.align === "end";
                    const direction = state.sort?.columnId === id ? state.sort.direction : null;
                    const ariaSort = direction ? ARIA_SORT[direction] : "none";
                    return (
                      <TableHead
                        key={id}
                        className={cn("h-8 px-3 font-normal", endAligned && "text-right")}
                        {...(column.sortable ? { "aria-sort": ariaSort } : {})}
                      >
                        {column.sortable ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            className="-mx-2"
                            onClick={() => update({ sort: nextSort(state.sort, id), pageIndex: 0 })}
                          >
                            {column.header}
                            {direction === "asc" && <ArrowUpIcon data-icon="inline-end" />}
                            {direction === "desc" && <ArrowDownIcon data-icon="inline-end" />}
                            {direction === null && <ArrowUpDownIcon data-icon="inline-end" className="opacity-50" />}
                          </Button>
                        ) : (
                          column.header
                        )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {visibleRows.map((row) => (
                <TableRow key={row.id} className="h-8" data-state={row.getIsSelected() ? "selected" : undefined}>
                  {row.getVisibleCells().map((cell) => {
                    const id = cell.column.id;
                    if (id === SELECT_COLUMN) {
                      return (
                        <TableCell key={id} className="h-8 px-3 py-0">
                          <Checkbox
                            aria-label={labels.selectRow}
                            checked={row.getIsSelected()}
                            onCheckedChange={(checked) => row.toggleSelected(Boolean(checked))}
                          />
                        </TableCell>
                      );
                    }
                    if (id === ACTIONS_COLUMN) {
                      return (
                        <TableCell key={id} className="h-8 px-3 py-0 text-right">
                          {rowActions?.(row.original as TRow)}
                        </TableCell>
                      );
                    }
                    const column = columnById.get(id);
                    if (!column) return null;
                    const original = row.original as TRow;
                    const value = column.accessor(original);
                    const text = formatValue(value);
                    const endAligned = column.numeric || column.align === "end";
                    return (
                      <TableCell
                        key={id}
                        title={column.cell ? undefined : text}
                        className={cn("h-8 px-3 py-0", endAligned && "text-right", column.numeric && "tabular-nums")}
                      >
                        {/* max-width has no effect on a table cell in auto layout, so an inner element truncates. */}
                        {column.cell || column.numeric ? (
                          (column.cell?.(original) ?? text)
                        ) : (
                          <span data-slot="data-table-text" className="block max-w-80 truncate">
                            {text}
                          </span>
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </table>
        </section>
      </WidgetState>

      <Separator />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-muted-foreground flex flex-wrap items-center gap-4 text-sm">
          <span className="tabular-nums">{fillLabel(labels.rowCount, { count: formatNumber(total) })}</span>
          <div className="flex items-center gap-2">
            <span>{labels.rowsPerPage}</span>
            <Select
              value={String(state.pageSize)}
              onValueChange={(value) => update({ pageSize: Number(value), pageIndex: 0 })}
            >
              <SelectTrigger size="sm" className="w-20" aria-label={labels.rowsPerPage}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent side="top">
                <SelectGroup>
                  {pageSizes.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <span className="tabular-nums">
            {fillLabel(labels.pageOf, { page: formatNumber(currentPage), total: formatNumber(pageCount) })}
          </span>
        </div>

        <Pagination className="mx-0 w-auto justify-start md:justify-end">
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                href="#"
                text=""
                aria-label={labels.previousPage}
                aria-disabled={!canGoBack}
                tabIndex={canGoBack ? undefined : -1}
                className={canGoBack ? undefined : "pointer-events-none opacity-50"}
                onClick={(event) => goToPage(event, currentPage - 1)}
              />
            </PaginationItem>
            {(pageNumbers[0] ?? 1) > 1 && (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            )}
            {pageNumbers.map((page) => (
              <PaginationItem key={page}>
                <PaginationLink href="#" isActive={page === currentPage} onClick={(event) => goToPage(event, page)}>
                  {formatNumber(page)}
                </PaginationLink>
              </PaginationItem>
            ))}
            {(pageNumbers.at(-1) ?? 1) < pageCount && (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            )}
            <PaginationItem>
              <PaginationNext
                href="#"
                text=""
                aria-label={labels.nextPage}
                aria-disabled={!canGoForward}
                tabIndex={canGoForward ? undefined : -1}
                className={canGoForward ? undefined : "pointer-events-none opacity-50"}
                onClick={(event) => goToPage(event, currentPage + 1)}
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </div>
  );
}
