"use client";

/**
 * Shared TanStack-backed data table. Wraps the `Table` primitives with a
 * `useReactTable` instance so every list table in the app shares one look and
 * one column contract instead of re-implementing `<Card><Table>…` markup.
 *
 * Column conventions live in `column.meta` (see `DataTableColumnMeta`):
 *   - `width`     — Tailwind width class (`w-36`, `w-[12rem]`); the table is
 *                   always `table-fixed`, so widthless columns share the rest.
 *   - `minWidth`  — Tailwind `min-w-*` floor. Put it on the flexible title
 *                   column so it can never be crushed to nothing by the fixed
 *                   columns; when the floor exceeds the column's share the table
 *                   scrolls horizontally (the container is `overflow-x-auto`)
 *                   instead of starving the title.
 *   - `hideBelow` — responsive breakpoint below which the whole column drops
 *                   (`"md"` → `hidden md:table-cell`). Put it on secondary
 *                   numeric/date columns so the title keeps room on narrow widths.
 *   - `align`     — header + cell text alignment.
 *   - `truncate`  — ellipsize the cell (pairs with a `title` on the content).
 *
 * Sorting is client-side by default (enable per column with `enableSorting`).
 * Server-paginated lists keep their href-driven `ListPagination` *below* this
 * component — the table only renders the current page's rows, so we never ship
 * the whole dataset to the browser.
 */
import * as React from "react";
import {
  type Column,
  type ColumnDef,
  type RowData,
  type RowSelectionState,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/**
 * Opt-in row selection. When passed, `DataTable` injects a leading checkbox
 * column (page-scoped select-all + indeterminate header) and reports the
 * selected ids back through `onChange`. Selection is controlled and
 * page-scoped — the ids are exactly the rows currently rendered. Requires the
 * caller to pass `getRowId` (TanStack keys selection by it); without it the
 * checkboxes can't map to stable ids.
 */
export type DataTableSelection<TData> = {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  ariaLabel?: { header?: string; row?: (row: TData) => string };
};

type Align = "left" | "right" | "center";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- generic params must match the base ColumnMeta signature
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Tailwind width class for the column, e.g. `w-36` or `w-[12rem]`. */
    width?: string;
    /**
     * Tailwind `min-w-*` floor applied to the head + cell. Use on the flexible
     * title column so it can never collapse below a readable width — the table
     * scrolls horizontally rather than crushing it.
     */
    minWidth?: string;
    /**
     * Responsive breakpoint below which the whole column (head + cell) is
     * hidden. Use on secondary numeric/date columns so the title keeps room on
     * narrow viewports.
     */
    hideBelow?: "sm" | "md" | "lg" | "xl";
    /** Header + cell horizontal alignment. */
    align?: Align;
    /** Ellipsize the cell (applies `max-w-0 truncate`). */
    truncate?: boolean;
    /** Extra classes for the header cell. */
    headerClassName?: string;
    /** Extra classes for the body cells. */
    cellClassName?: string;
  }
}

const alignClass: Record<Align, string> = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
};

// Static map so Tailwind sees the literal class strings (no runtime interpolation
// that the JIT scanner would miss). Applied to head + cell so a column drops as a unit.
const hideBelowClass: Record<"sm" | "md" | "lg" | "xl", string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
};

export function DataTable<TData, TValue>({
  columns,
  data,
  getRowId,
  selection,
  empty,
  emptyLabel,
  initialSorting,
  rowClassName,
  groupHeader,
  rowDetail,
  footer,
  className,
  "aria-label": ariaLabel,
}: {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  getRowId?: (row: TData, index: number) => string;
  /** Opt-in page-scoped row selection (see `DataTableSelection`). */
  selection?: DataTableSelection<TData>;
  /** Rendered instead of the table when there are zero rows (e.g. <EmptyState />). */
  empty?: React.ReactNode;
  /** Fallback in-card message when `empty` isn't provided and there are no rows. */
  emptyLabel?: string;
  initialSorting?: SortingState;
  rowClassName?: (row: TData) => string | undefined;
  /**
   * Called per row in render order; a non-null return renders a full-colspan
   * section-header row above that row. Requires data pre-ordered by group —
   * do not combine with sortable columns (client sort would scramble sections).
   */
  groupHeader?: (row: TData, index: number) => React.ReactNode | null;
  /**
   * Called per row; a non-null return renders a full-colspan detail row below
   * that row — e.g. an expanded drill-down panel for the selected row.
   */
  rowDetail?: (row: TData, index: number) => React.ReactNode | null;
  /** Rendered inside the card below the table — e.g. server-pagination controls. */
  footer?: React.ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const [sorting, setSorting] = React.useState<SortingState>(initialSorting ?? []);

  // Derive TanStack's RowSelectionState from the controlled `selectedIds` — no
  // second source of truth. Keyed by `getRowId`, so selection only works when
  // the caller passes one.
  const rowSelection = React.useMemo<RowSelectionState>(
    () => Object.fromEntries((selection?.selectedIds ?? []).map((id) => [id, true])),
    [selection?.selectedIds],
  );

  // The select column is injected here so no list has to redefine it. It reuses
  // the `meta.width` convention to fit the table-fixed layout.
  const allColumns = React.useMemo<ColumnDef<TData, TValue>[]>(
    () => (selection ? [selectionColumn<TData, TValue>(selection.ariaLabel), ...columns] : columns),
    [columns, selection],
  );

  const table = useReactTable({
    data,
    columns: allColumns,
    getRowId,
    enableRowSelection: !!selection,
    state: { sorting, ...(selection ? { rowSelection } : {}) },
    onSortingChange: setSorting,
    onRowSelectionChange: selection
      ? (updater) => {
          const next = typeof updater === "function" ? updater(rowSelection) : updater;
          selection.onChange(Object.keys(next).filter((id) => next[id]));
        }
      : undefined,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  if (data.length === 0 && empty) {
    return <>{empty}</>;
  }

  return (
    <Card className={cn("overflow-hidden p-0", className)}>
      <Table
        aria-label={ariaLabel}
        className="table-fixed [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4"
      >
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="hover:bg-transparent">
              {headerGroup.headers.map((header) => {
                const meta = header.column.columnDef.meta;
                return (
                  <TableHead
                    key={header.id}
                    className={cn(
                      "text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase",
                      meta?.width,
                      meta?.minWidth,
                      meta?.hideBelow && hideBelowClass[meta.hideBelow],
                      meta?.align && alignClass[meta.align],
                      meta?.headerClassName,
                    )}
                  >
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <DataTableColumnHeader column={header.column} align={meta?.align}>
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </DataTableColumnHeader>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell
                colSpan={allColumns.length}
                className="text-muted-foreground py-10 text-center text-sm"
              >
                {emptyLabel}
              </TableCell>
            </TableRow>
          ) : (
            table.getRowModel().rows.map((row, index) => {
              const header = groupHeader?.(row.original, index);
              const detail = rowDetail?.(row.original, index);
              return (
                <React.Fragment key={row.id}>
                  {header != null ? (
                    <TableRow className="bg-surface-2 hover:bg-surface-2">
                      <TableCell colSpan={allColumns.length} className="py-[9px]">
                        {header}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  <TableRow className={rowClassName?.(row.original)}>
                    {row.getVisibleCells().map((cell) => {
                      const meta = cell.column.columnDef.meta;
                      return (
                        <TableCell
                          key={cell.id}
                          truncate={meta?.truncate}
                          className={cn(
                            meta?.minWidth,
                            meta?.hideBelow && hideBelowClass[meta.hideBelow],
                            meta?.align && alignClass[meta.align],
                            meta?.cellClassName,
                          )}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                  {detail != null ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={allColumns.length} className="bg-surface-sunken p-0">
                        {detail}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </React.Fragment>
              );
            })
          )}
        </TableBody>
      </Table>
      {footer}
    </Card>
  );
}

/**
 * The injected leading checkbox column. `id: "__select"`, never sortable, fixed
 * narrow width. Header drives page-scoped select-all with an indeterminate
 * middle state; cells toggle their own row.
 */
function selectionColumn<TData, TValue>(
  ariaLabel?: DataTableSelection<TData>["ariaLabel"],
): ColumnDef<TData, TValue> {
  return {
    id: "__select",
    enableSorting: false,
    meta: { width: "w-10" },
    header: ({ table }) => (
      <Checkbox
        checked={table.getIsAllPageRowsSelected()}
        indeterminate={table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()}
        onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
        aria-label={ariaLabel?.header}
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        onCheckedChange={(value) => row.toggleSelected(!!value)}
        aria-label={ariaLabel?.row?.(row.original)}
      />
    ),
  };
}

/**
 * Sortable header trigger. A bare <button> (not <Button>) on purpose — it sits
 * inline inside the header cell and must inherit the uppercase header type
 * without the Button component's height/padding. Carries its own focus ring.
 */
export function DataTableColumnHeader<TData, TValue>({
  column,
  align,
  children,
}: {
  column: Column<TData, TValue>;
  align?: Align;
  children: React.ReactNode;
}) {
  const sorted = column.getIsSorted();
  return (
    <button
      type="button"
      onClick={() => column.toggleSorting(sorted === "asc")}
      className={cn(
        "text-muted-foreground hover:text-foreground focus-visible:ring-brand-ring flex w-full items-center gap-1 rounded font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase transition-colors outline-none focus-visible:ring-2",
        align === "right" && "flex-row-reverse",
        align === "center" && "justify-center",
      )}
    >
      <span className={cn("min-w-0 truncate", align === "right" && "text-right")}>{children}</span>
      {sorted === "asc" ? (
        <ArrowUp className="size-3 shrink-0" />
      ) : sorted === "desc" ? (
        <ArrowDown className="size-3 shrink-0" />
      ) : (
        <ChevronsUpDown className="size-3 shrink-0 opacity-50" />
      )}
    </button>
  );
}
