import { Badge } from "@/components/ui/badge";
import { ApiKeyCards, type ApiKeyListRow } from "./api-keys-browser";

/** One visual section of the grouped list: a header + this page's slice of its grants. */
export type ApiKeyGroupedSection = {
  key: string;
  label: string;
  count: number;
  rows: ApiKeyListRow[];
};

/**
 * Grouped grant list rendered as flat visual sections under one bottom
 * paginator: each section is a static header (label + the group's full count)
 * above its slice of the current page's grants. A group larger than the page
 * size spans pages, so its header repeats with the same full count — there is
 * no collapse and no per-group "load more", so every view state lives in the
 * URL and a link reproduces the exact view.
 */
export function ApiKeyGroupedSections({ sections }: { sections: ApiKeyGroupedSection[] }) {
  return (
    <div className="grid gap-5">
      {sections.map((section) => (
        <section key={section.key} className="grid gap-2">
          <div className="flex items-center gap-2 px-1">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{section.label}</span>
            <Badge variant="soft" className="font-mono text-[11px]">
              {section.count}
            </Badge>
          </div>
          <ApiKeyCards keys={section.rows} />
        </section>
      ))}
    </div>
  );
}
