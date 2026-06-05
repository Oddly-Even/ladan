/**
 * Page-number items with ellipses for a pagination control (1, 2, …, n).
 * Shared by the href-driven `ListPagination` and the client-driven file-panel
 * pagination so both render the same ellipsis behavior.
 */
export function pageItems(currentPage: number, pageCount: number): Array<number | "ellipsis"> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  const items = new Set<number>([1, pageCount, currentPage]);
  if (currentPage > 1) items.add(currentPage - 1);
  if (currentPage < pageCount) items.add(currentPage + 1);

  const sorted = [...items].sort((a, b) => a - b);
  const result: Array<number | "ellipsis"> = [];
  for (const page of sorted) {
    const previous = result[result.length - 1];
    if (typeof previous === "number" && page - previous > 1) {
      result.push("ellipsis");
    }
    result.push(page);
  }
  return result;
}
