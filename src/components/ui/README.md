# UI conventions

Shared primitives live here (`base-nova` shadcn style on **Base UI** + Tailwind v4, CSS-first
`@theme` in `src/app/globals.css`). Before hand-rolling anything, check this folder and the shadcn
registry (`bunx shadcn@latest mcp` is wired up — ask it to find a primitive). The rules below are
already true across the app; keep them that way so the UI doesn't drift.

## Buttons — variant per action

Always use `<Button>` (`button.tsx`); don't hand-roll a styled `<button>` for a button action.

| Action                                   | variant / size                                                 |
| ---------------------------------------- | -------------------------------------------------------------- |
| Primary submit / create                  | `variant="default"` (the implicit one)                         |
| Secondary action (rotate, edit, toggle)  | `variant="outline"`                                            |
| Cancel / toolbar / low-emphasis          | `variant="ghost"`                                              |
| Delete / irreversible                    | `variant="destructive"`                                        |
| Navigation rendered as text              | `variant="link"`                                               |
| Row-action menu trigger                  | `variant="ghost" size="icon-sm"` + `MoreHorizontal`            |
| Compact icon button (dismiss, back, ...) | `variant="ghost" size="icon-xs"` (size-6) / `icon-sm` (size-7) |

A bare `<button>` is only justified for genuinely non-button surfaces: selectable cards, nav rows,
list items, clickable text/links, dropzones, segmented toggles. When you do go bare, give it a
`focus-visible` ring and leave a one-line comment on _why_ it isn't a `<Button>`.

## Dialogs

Use the shared shells in `form-dialog.tsx` instead of hand-rolling header/footer markup:

- **`FormDialog`** — create/edit forms. Wraps `Dialog` → `DialogContent` → header → `<form>` →
  ghost-Cancel/primary-submit footer. Pass `onSubmit`, `submitLabel`, `submitting`, optional
  `submitDisabled`. Keep field `useState` + the submit handler in the caller (these shells are
  structural only — the app deliberately uses hand-rolled `useState`, not react-hook-form). Put
  reset-on-close in the caller's `onOpenChange` (it fires with `false` on Cancel/Esc/backdrop).
- **`ConfirmDialog`** — delete/confirm flows. Pass `onConfirm`, `confirmLabel`, `pending`, and
  `destructive` for the red action. Extra content (e.g. a list of affected items) goes in
  `children`. Reference: `mcp-servers/mcp-server-actions.tsx` (form) and
  `crawls/source-row-actions.tsx` (confirm).

Footer convention (enforced by the shells): ghost **Cancel** on the left, primary/destructive
action on the right. A few dialogs stay on the raw `Dialog` primitives on purpose: multi-step
wizards (`new-source-dialog`, the goal-funnel package builder), interactive/preview dialogs
(`search-tool-dialog`, the indexed-pages preview), and the model-edit dialogs that remount on open
to reset state (`providers/edit-*-model-dialog`).

## Form validation

Forms are hand-rolled `useState` (not react-hook-form — there is no `form.tsx`). For client-side,
per-field validation use **`FieldError`** (`field-error.tsx`): render it under the field and set
`aria-invalid` + `aria-describedby={errorId}` on the input so the message is announced and
associated. Reference: `new-collection-dialog.tsx`, `users/new-user-dialog.tsx`. Server/submit
failures still surface via `toast` — `FieldError` is only for inline per-field validation.

## Tables

Two tiers:

- **`DataTable`** (`data-table.tsx`, TanStack-backed) — use for every list/data table. Columns
  carry their layout in `column.meta`:
  - `width` — Tailwind width class (`w-36`, `w-[35%]`). The table is always `table-fixed`, so
    columns **without** a width share the remainder. This is what prevents column overlap.
  - `align` — `"left" | "right" | "center"` (header + cells).
  - `truncate` — ellipsize the cell (bundles `max-w-0 truncate`); pair with a `title` on the
    content. Plain `truncate` is a no-op without a bounded width — use this prop.
  - `headerClassName` / `cellClassName` — escape hatches.
  - `empty` (e.g. `<EmptyState />`) renders instead of the table at zero rows; `footer` renders
    inside the card (server-pagination controls).
  - Sorting is client-side; enable per column with `enableSorting`. `DataTable` is a **pure render
    of `data`** — server pollers / `router.refresh()` that update the rows keep working untouched.
- **`Table` primitives** (`table.tsx`) — for embedded sub-tables that aren't standalone lists
  (e.g. the per-credential model tables on `/providers`, which live inside a card and have
  stateful click-to-edit rows). `TableCell`/`TableHead` also expose the same `truncate` prop.

## Selects, dropdowns, comboboxes

- `Select` options stay single-line and ellipsize (`SelectItem` truncates). In forms, the trigger
  should fill its container (`w-full`).
- `DropdownMenu` content sizes to its own content (not the trigger width), so action menus opened
  from an icon button are readable; items are `whitespace-nowrap`.
- `Combobox` (`combobox.tsx`) wraps Base UI; the muni picker (`municipality-combobox.tsx`) is the
  canonical consumer. `new-source-dialog.tsx` still hand-rolls a raw `@base-ui` muni picker — a
  known duplication to fold into `MunicipalityCombobox` later (kept as-is for now because the
  inline type-ahead interaction differs from the shared button-opens-popup one).
