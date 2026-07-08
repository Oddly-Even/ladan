import { getFormatter, getTranslations } from "next-intl/server";
import { KeyRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { ApiKeyNameEditor } from "./api-key-name-editor";

/**
 * Compact one-row (~52px) detail header for the master–detail view: icon tile ·
 * inline-editable name · mono metadata (token suffix, surface chips, scope
 * counts, last used) · right-aligned status chip. Replaces the old PageHeader
 * block (big tile + 2-row metadata) — created-by + 30d cost moved to the
 * Inställningar tab. At narrow width the metadata clips first; name + status
 * always win.
 */
export async function ApiKeyDetailHeader({
  apiKeyId,
  name,
  tokenPreview,
  surfaces,
  capabilityCount,
  collectionCount,
  lastUsedAt,
  revoked,
}: {
  apiKeyId: string;
  name: string;
  tokenPreview: string;
  surfaces: ApiKeySurface[];
  /** Capability ceiling size; null ⇒ every capability (no chip). */
  capabilityCount: number | null;
  /** Collection ceiling size; 0 ⇒ unrestricted (no chip). */
  collectionCount: number;
  lastUsedAt: Date | null;
  revoked: boolean;
}) {
  const [tList, tScope, fmt] = await Promise.all([
    getTranslations("ApiKeys.list"),
    getTranslations("ApiKeys.scope"),
    getFormatter(),
  ]);

  return (
    <div className="flex min-h-[52px] items-center gap-3">
      <span className="bg-brand-muted text-foreground grid size-[30px] shrink-0 place-items-center rounded-md">
        <KeyRound className="size-4" strokeWidth={1.75} aria-hidden />
      </span>

      <h1 className="font-heading min-w-0 text-[18px] leading-6 font-semibold tracking-[-0.015em]">
        <ApiKeyNameEditor apiKeyId={apiKeyId} name={name} compact />
      </h1>

      {/* Metadata takes only the leftover space (basis-0 grow) and clips inside
          it, so a narrow window squeezes this before the name or the status. */}
      <span className="text-muted-foreground flex min-w-0 flex-[1_1_0] items-center gap-2 overflow-hidden font-mono text-[12px] whitespace-nowrap [&>*]:shrink-0">
        <span>{tList("preview", { token: tokenPreview })}</span>
        <span aria-hidden>·</span>
        {surfaces.map((s) => (
          <Badge key={s} variant="soft" className="font-mono text-[11px]">
            {tList(`surface.${s}`)}
          </Badge>
        ))}
        {capabilityCount !== null ? (
          <span>· {tScope("capabilitiesCount", { count: capabilityCount })}</span>
        ) : null}
        {collectionCount > 0 ? (
          <span>· {tScope("collectionsCount", { count: collectionCount })}</span>
        ) : null}
        <span>
          ·{" "}
          {lastUsedAt
            ? tList("lastUsed", { date: fmt.relativeTime(lastUsedAt, new Date()) })
            : tList("lastUsedNever")}
        </span>
      </span>

      <StatusBadge tone={revoked ? "negative" : "positive"} className="shrink-0">
        {revoked ? tList("revoked") : tList("statusActive")}
      </StatusBadge>
    </div>
  );
}
