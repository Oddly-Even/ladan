import { getTranslations } from "next-intl/server";
import { Building2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ResourceTagRow } from "@/lib/resource-tags";

// Domain tags (`dept:*`) are operator org-structure, not free-form labels — they
// get a distinct treatment (icon + soft variant) so they stand out from regular
// tags. `dept:` mirrors DOMAIN_KEY_PREFIX in src/lib/auth/domain-scope.ts.
const isDomainTag = (key: string) => key.startsWith("dept:");
const domainTagName = (tag: Pick<ResourceTagRow, "key" | "label">) =>
  tag.label || tag.key.slice("dept:".length);

type ResourceTagTranslationKey =
  | "mcpGenerated"
  | "openEplatform"
  | "dedicated"
  | "templateKnowledge"
  | "templateFileWorkbench"
  | "templateAudioTranscription"
  | "templateGrounding"
  | "templateAppsDemo"
  | "templateManagement"
  | "feeds"
  | "catalog";

export type ResourceTagTranslator = (key: ResourceTagTranslationKey) => string;

export async function ResourceTagBadges({
  tags,
  compact = false,
}: {
  tags: ResourceTagRow[];
  compact?: boolean;
}) {
  if (tags.length === 0) return null;
  const t = await getTranslations("ResourceTags");
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {tags.map((tag) =>
        isDomainTag(tag.key) ? (
          <Badge
            key={tag.id}
            variant="soft"
            className={compact ? "h-4 px-1.5 text-[10px] font-medium" : undefined}
          >
            <Building2 data-icon="inline-start" strokeWidth={1.5} aria-hidden />
            {domainTagName(tag)}
          </Badge>
        ) : (
          <Badge
            key={tag.id}
            variant={compact ? "outline" : "tag"}
            className={
              compact
                ? "border-tag/25 bg-tag-muted text-tag h-4 px-1.5 font-mono text-[10px] font-medium"
                : undefined
            }
          >
            {resourceTagLabel(tag, t)}
          </Badge>
        ),
      )}
    </span>
  );
}

export function resourceTagLabel(
  tag: Pick<ResourceTagRow, "key" | "label">,
  t: ResourceTagTranslator,
): string {
  switch (tag.key) {
    case "mcp_generated":
      return t("mcpGenerated");
    case "open_eplatform":
      return t("openEplatform");
    case "dedicated":
      return t("dedicated");
    case "template:knowledge":
      return t("templateKnowledge");
    case "template:file-workbench":
      return t("templateFileWorkbench");
    case "template:audio-transcription":
      return t("templateAudioTranscription");
    case "feeds":
      return t("feeds");
    case "catalog":
      return t("catalog");
    case "template:grounding":
      return t("templateGrounding");
    case "template:apps-demo":
      return t("templateAppsDemo");
    case "template:management":
      return t("templateManagement");
    default:
      return tag.label;
  }
}

export function resourceTagFilterOptions(
  tags: Pick<ResourceTagRow, "key" | "label">[],
  allLabel: string,
  t: ResourceTagTranslator,
) {
  const byKey = new Map<string, string>();
  for (const tag of tags) {
    if (!byKey.has(tag.key)) byKey.set(tag.key, resourceTagLabel(tag, t));
  }
  return [
    { value: "all", label: allLabel },
    ...[...byKey.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
}
