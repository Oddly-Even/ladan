"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Data-table layout convention (so columns can never visually collide):
 * pass `className="table-fixed"` on <Table>, give each <TableHead> an explicit
 * width (e.g. `w-40`, `w-[12rem]`), and set `truncate` on any cell whose
 * content is unbounded (URLs, names, descriptions). The `truncate` prop bundles
 * the `max-w-0 truncate` combo that actually ellipsizes — plain `truncate` is a
 * no-op without a bounded width. See `crawls/page.tsx` for the canonical layout.
 *
 * Most list tables go through `DataTable` (src/components/ui/data-table.tsx)
 * instead of these primitives directly; it owns the convention and adds the
 * `minWidth` (floor on the flexible title column) and `hideBelow` (drop a
 * secondary column on narrow viewports) `column.meta` knobs. Reach for those
 * before hand-tuning widths — they are how a title column stops getting starved
 * on smaller screens.
 */
function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full min-w-0 overflow-x-auto">
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead data-slot="table-header" className={cn("[&_tr]:border-b", className)} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn("bg-muted/50 border-t font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "hover:bg-surface-2 has-aria-expanded:bg-surface-2 data-[state=selected]:bg-surface-2 border-b transition-colors duration-150 ease-[var(--ease-out-quart)]",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({
  className,
  truncate,
  ...props
}: React.ComponentProps<"th"> & { truncate?: boolean }) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "bg-surface-2 text-muted-foreground min-w-0 truncate px-[14px] py-[11px] text-left align-bottom font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase [&:has([role=checkbox])]:pr-0",
        truncate && "max-w-0 truncate",
        className,
      )}
      {...props}
    />
  );
}

// `truncate` bundles `max-w-0 truncate` — the reliable combo for ellipsizing a
// cell whose column has a width (works in both fixed and auto layouts). Pair
// with a `title` on the cell content so the full value stays discoverable.
function TableCell({
  className,
  truncate,
  ...props
}: React.ComponentProps<"td"> & { truncate?: boolean }) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "min-w-0 px-[14px] py-[13px] align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        truncate && "max-w-0 truncate",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("text-muted-foreground mt-4 text-sm", className)}
      {...props}
    />
  );
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
