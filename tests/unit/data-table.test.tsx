import { useState } from "react";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DataTable } from "../../src/ui/widgets/data-table/data-table";
import type { DataTableColumn, DataTableState } from "../../src/ui/widgets/data-table/types";

type Row = { id: string; name: string; team: string; seats: number };

const rows: Row[] = Array.from({ length: 60 }, (_, index) => ({
  id: `r${index}`,
  name: `Name ${String(index).padStart(2, "0")}`,
  team: index % 2 === 0 ? "Core" : "Growth",
  seats: 1000 + index,
}));

const columns: DataTableColumn<Row>[] = [
  { id: "name", header: "Name", accessor: (row) => row.name, sortable: true },
  {
    id: "team",
    header: "Team",
    accessor: (row) => row.team,
    filter: {
      options: [
        { label: "Core", value: "Core" },
        { label: "Growth", value: "Growth" },
      ],
    },
  },
  { id: "seats", header: "Seats", accessor: (row) => row.seats, numeric: true, sortable: true },
];

const base = { columns, getRowId: (row: Row) => row.id, caption: "People" };

const bodyRows = () => screen.getAllByRole("row").filter((row) => row.closest("tbody"));
const firstName = () => within(bodyRows()[0] as HTMLElement).getAllByRole("cell")[0]?.textContent;

describe("DataTable in client mode", () => {
  it("shows one page of rows with correct totals", () => {
    render(<DataTable {...base} rows={rows} />);
    expect(bodyRows()).toHaveLength(25);
    expect(screen.getByText("60 rows")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("sorts", async () => {
    render(<DataTable {...base} rows={rows} />);
    const header = screen.getByRole("columnheader", { name: /Name/ });
    expect(header).toHaveAttribute("aria-sort", "none");
    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(firstName()).toBe("Name 00");
    await userEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "descending");
    expect(firstName()).toBe("Name 59");
  });

  it("searches across columns", async () => {
    render(<DataTable {...base} rows={rows} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Search" }), "Name 07");
    expect(bodyRows()).toHaveLength(1);
    expect(screen.getByText("1 rows")).toBeInTheDocument();
  });

  it("filters by a column's single-select filter, and can clear it", async () => {
    render(<DataTable {...base} rows={rows} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Team" }));
    await userEvent.click(await screen.findByRole("option", { name: "Growth" }));
    expect(screen.getByText("30 rows")).toBeInTheDocument();
    expect(firstName()).toBe("Name 01");

    await userEvent.click(screen.getByRole("combobox", { name: "Team" }));
    await userEvent.click(await screen.findByRole("option", { name: "All" }));
    expect(screen.getByText("60 rows")).toBeInTheDocument();
  });

  it("pages", async () => {
    render(<DataTable {...base} rows={rows} />);
    await userEvent.click(screen.getByRole("link", { name: "Next page" }));
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    expect(firstName()).toBe("Name 25");
  });

  it("returns to the first page when a search changes", async () => {
    render(<DataTable {...base} rows={rows} />);
    await userEvent.click(screen.getByRole("link", { name: "Next page" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search" }), "Name");
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("reports selected rows", async () => {
    const onSelectionChange = vi.fn();
    render(<DataTable {...base} rows={rows} selectable onSelectionChange={onSelectionChange} />);
    await userEvent.click(within(bodyRows()[0] as HTMLElement).getByRole("checkbox"));
    expect(onSelectionChange).toHaveBeenLastCalledWith(["r0"]);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("hides and shows columns", async () => {
    render(<DataTable {...base} rows={rows} />);
    await userEvent.click(screen.getByRole("button", { name: "Columns" }));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Seats" }));
    expect(screen.queryByRole("columnheader", { name: /Seats/ })).not.toBeInTheDocument();
  });

  it("renders row actions", () => {
    render(<DataTable {...base} rows={rows} rowActions={(row) => <button type="button">Edit {row.id}</button>} />);
    expect(screen.getByRole("button", { name: "Edit r0" })).toBeInTheDocument();
  });

  it("aligns numeric columns with tabular numbers", () => {
    render(<DataTable {...base} rows={rows} />);
    const cell = within(bodyRows()[0] as HTMLElement).getByText("1,000");
    expect(cell).toHaveClass("tabular-nums", "text-right");
  });

  it("keeps a persistent header", () => {
    const { container } = render(<DataTable {...base} rows={rows} />);
    expect(container.querySelector("thead")).toHaveClass("sticky", "top-0");
  });
});

describe("DataTable states", () => {
  it("shows the empty state for no rows", () => {
    const { container } = render(<DataTable {...base} rows={[]} />);
    expect(container.querySelector("[data-widget-state=empty]")).toBeInTheDocument();
    expect(container.querySelector("tbody")).not.toBeInTheDocument();
  });

  it("shows the loading state", () => {
    render(<DataTable {...base} rows={[]} status="loading" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("shows the error state with a retry", async () => {
    const onRetry = vi.fn();
    render(<DataTable {...base} rows={[]} status="error" errorMessage="Failed" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

const initial: DataTableState = { pageIndex: 0, pageSize: 25, sort: null, search: "", filters: {} };

function Server({ onChange }: { onChange: (state: DataTableState) => void }) {
  const [state, setState] = useState(initial);
  return (
    <DataTable
      {...base}
      mode="server"
      rows={rows.slice(0, 25).reverse()}
      rowCount={12450}
      state={state}
      onStateChange={(next) => {
        setState(next);
        onChange(next);
      }}
    />
  );
}

describe("DataTable in server mode", () => {
  it("shows totals from rowCount", () => {
    render(<Server onChange={vi.fn()} />);
    expect(screen.getByText("12,450 rows")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 498")).toBeInTheDocument();
  });

  it("sends sorting to the product and doesn't sort locally", async () => {
    const onChange = vi.fn();
    render(<Server onChange={onChange} />);
    const before = firstName();
    await userEvent.click(within(screen.getByRole("columnheader", { name: /Name/ })).getByRole("button"));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: { columnId: "name", direction: "asc" } }),
    );
    expect(firstName()).toBe(before);
  });

  it("sends search to the product and doesn't filter locally", async () => {
    const onChange = vi.fn();
    render(<Server onChange={onChange} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Search" }), "zzz");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ search: "zzz", pageIndex: 0 }));
    expect(bodyRows()).toHaveLength(25);
  });

  it("sends column filters to the product and doesn't filter locally", async () => {
    const onChange = vi.fn();
    render(<Server onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Team" }));
    await userEvent.click(await screen.findByRole("option", { name: "Growth" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ filters: { team: "Growth" } }));
    expect(bodyRows()).toHaveLength(25);
  });

  it("sends paging to the product", async () => {
    const onChange = vi.fn();
    render(<Server onChange={onChange} />);
    await userEvent.click(screen.getByRole("link", { name: "Next page" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ pageIndex: 1 }));
  });
});

describe("DataTable labels", () => {
  it("replaces built-in text through labels", () => {
    render(
      <DataTable
        {...base}
        rows={rows}
        labels={{
          search: "Suchen",
          columns: "Spalten",
          rowsPerPage: "Zeilen pro Seite",
          pageOf: "Seite {page} von {total}",
          rowCount: "{count} Zeilen",
          nextPage: "Weiter",
          previousPage: "Zurück",
        }}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Suchen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Spalten" })).toBeInTheDocument();
    expect(screen.getByText("Zeilen pro Seite")).toBeInTheDocument();
    expect(screen.getByText("Seite 1 von 3")).toBeInTheDocument();
    expect(screen.getByText("60 Zeilen")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Weiter" })).toBeInTheDocument();
  });
});
