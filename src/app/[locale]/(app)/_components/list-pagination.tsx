import type React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
} from "@/components/ui/pagination";

function pageItems(currentPage: number, pageCount: number): Array<number | "ellipsis"> {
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

function hrefFor(pathname: string, searchParams: URLSearchParams, page: number): string {
  const params = new URLSearchParams(searchParams.toString());
  if (page <= 1) params.delete("page");
  else params.set("page", String(page));
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function PageButton({
  href,
  children,
  isActive,
  ariaLabel,
}: {
  href: string;
  children: React.ReactNode;
  isActive?: boolean;
  ariaLabel?: string;
}) {
  return (
    <Button
      variant={isActive ? "outline" : "ghost"}
      size="icon"
      nativeButton={false}
      render={
        <Link href={href} aria-label={ariaLabel} aria-current={isActive ? "page" : undefined} />
      }
    >
      {children}
    </Button>
  );
}

function PreviousButton({
  href,
  disabled,
  label,
}: {
  href: string;
  disabled: boolean;
  label: string;
}) {
  if (disabled) {
    return (
      <Button variant="ghost" size="sm" disabled>
        <ChevronLeft data-icon="inline-start" />
        <span className="hidden sm:inline">{label}</span>
      </Button>
    );
  }

  return (
    <Button variant="ghost" size="sm" nativeButton={false} render={<Link href={href} />}>
      <ChevronLeft data-icon="inline-start" />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

function NextButton({ href, disabled, label }: { href: string; disabled: boolean; label: string }) {
  if (disabled) {
    return (
      <Button variant="ghost" size="sm" disabled>
        <span className="hidden sm:inline">{label}</span>
        <ChevronRight data-icon="inline-end" />
      </Button>
    );
  }

  return (
    <Button variant="ghost" size="sm" nativeButton={false} render={<Link href={href} />}>
      <span className="hidden sm:inline">{label}</span>
      <ChevronRight data-icon="inline-end" />
    </Button>
  );
}

export function ListPagination({
  pathname,
  searchParams,
  currentPage,
  pageCount,
  labels,
}: {
  pathname: string;
  searchParams: URLSearchParams;
  currentPage: number;
  pageCount: number;
  labels: {
    previous: string;
    next: string;
    page: (page: number) => string;
  };
}) {
  if (pageCount <= 1) return null;

  return (
    <Pagination className="mt-4">
      <PaginationContent>
        <PaginationItem>
          <PreviousButton
            disabled={currentPage <= 1}
            href={hrefFor(pathname, searchParams, currentPage - 1)}
            label={labels.previous}
          />
        </PaginationItem>

        {pageItems(currentPage, pageCount).map((item, index) => (
          <PaginationItem key={`${item}-${index}`}>
            {item === "ellipsis" ? (
              <PaginationEllipsis />
            ) : (
              <PageButton
                href={hrefFor(pathname, searchParams, item)}
                isActive={item === currentPage}
                ariaLabel={labels.page(item)}
              >
                {item}
              </PageButton>
            )}
          </PaginationItem>
        ))}

        <PaginationItem>
          <NextButton
            disabled={currentPage >= pageCount}
            href={hrefFor(pathname, searchParams, currentPage + 1)}
            label={labels.next}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
