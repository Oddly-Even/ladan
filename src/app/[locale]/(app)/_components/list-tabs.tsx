import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

export type ListTab = {
  value: string;
  label: string;
  /** Optional badge count rendered next to the label. */
  count?: number;
};

function hrefFor(
  pathname: string,
  searchParams: URLSearchParams,
  paramName: string,
  value: string,
  defaultValue: string,
): string {
  const params = new URLSearchParams(searchParams.toString());
  // Switching tab is a fresh view — drop pagination so we land on page 1.
  params.delete("page");
  if (value === defaultValue) params.delete(paramName);
  else params.set(paramName, value);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * URL-param-driven segmented tabs for server-rendered list pages. Rendered as
 * <Link>s (not the stateful Base UI `Tabs` primitive, which is client-controlled
 * and can't drive navigation) so the active tab lives in the URL and composes
 * with the page's filters + pagination. Styling mirrors the `line` Tabs variant.
 */
export function ListTabs({
  tabs,
  activeValue,
  defaultValue = "all",
  pathname,
  searchParams,
  paramName,
}: {
  tabs: ListTab[];
  activeValue: string;
  defaultValue?: string;
  pathname: string;
  searchParams: URLSearchParams;
  paramName: string;
}) {
  return (
    <div className="mb-3 inline-flex h-8 w-fit items-center gap-1">
      {tabs.map((tab) => {
        const isActive = tab.value === activeValue;
        return (
          <Link
            key={tab.value}
            href={hrefFor(pathname, searchParams, paramName, tab.value, defaultValue)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "focus-visible:ring-ring/50 relative inline-flex h-full items-center gap-1.5 rounded-md border border-transparent px-2 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px]",
              "after:bg-foreground after:absolute after:inset-x-0 after:bottom-[-5px] after:h-0.5 after:opacity-0 after:transition-opacity",
              isActive
                ? "text-foreground after:opacity-100"
                : "text-foreground/60 hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.count != null ? (
              <span className="text-muted-foreground text-[11px] tabular-nums">{tab.count}</span>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}
