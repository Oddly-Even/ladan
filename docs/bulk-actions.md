# Bulk actions on list views

Operator list views support selecting several rows and acting on them in one gesture. Tick the row checkboxes, and a floating action bar appears with the operations that apply to that list. The bar reports how many rows are selected, clears the selection, and runs each action against the current selection.

The checkboxes select the rows on the page you are looking at, and the header checkbox toggles the whole page with an indeterminate middle state. When more rows match the current filter than fit on the page, the bulk bar offers a "select all N matching" affordance that extends the selection across every page. The lists are server-paginated, so only the current page reaches the browser; selecting all matching rows applies the action to the full filtered set, not just what is loaded.

## Where it is wired

- **Crawl sources** (`/crawls`): delete, pause, resume, run now, tag, and add to a knowledge space. Tag and add-to-collection open a small picker first. Re-run runs each source under its first linked knowledge space, so a paused or already-running source lands in the failure summary rather than blocking the batch.
- **Sources overview** (`/sources`): delete. Web rows delete their crawl source and push rows delete their data source. Manual-upload rows have no standalone delete (they are files inside a knowledge space) and report a clear failure.
- **Push sources** (`/sources/push`): delete, pause, and resume. Every row is a push data source, so the actions fan out with no per-row branching.

## How a bulk action runs

A bulk action is the existing single-item operation run once per selected id. There is no separate "bulk delete" service path or audit entry. `runBulk` fans the selection out over the per-item command with bounded concurrency, so every item keeps its own RBAC check and its own audit row. The action returns a partial-success summary, and the bar toasts one of three outcomes: all succeeded, N of M succeeded, or all failed. The first failure message rides along as the toast description.

A fully denied caller fails every item identically, which surfaces as an all-failed toast. Each bulk server action also does one upfront authority check, so a caller with no permission fails fast before any work runs.

## Adding bulk actions to another list

The pieces are resource-agnostic.

1. Pass the `selection` prop to `DataTable` (`selectedIds` + `onChange`). The table injects the leading checkbox column itself. The list must pass `getRowId`, since selection is keyed by it.
2. Hold the selected ids in a small client wrapper and render `BulkActionBar` next to the table.
3. Give the bar a `BulkAction[]` array. Each action has a label, an optional confirm dialog, an optional pre-run picker, and a `run(ids)` that calls a bulk server action.
4. Write the bulk server action as one authority check plus `runBulk` over the existing single-item command, then one `revalidatePath`. Do not write a new batched service method or a new audit action.

Strings live in the `BulkActions` namespace in both `src/messages/sv.json` and `src/messages/en.json`.

Source: `src/lib/commands/bulk.ts` (`runBulk` fan-out), `src/components/ui/data-table.tsx` (selection prop + injected checkbox column), `src/app/[locale]/(app)/_components/bulk-action-bar.tsx` (the bar), the `bulk*` actions in `src/app/actions/sources.ts`, and the list wrappers `src/app/[locale]/(app)/crawls/crawls-list.tsx`, `src/app/[locale]/(app)/sources/sources-list.tsx`, and `src/app/[locale]/(app)/sources/push/push-sources-list.tsx`.
