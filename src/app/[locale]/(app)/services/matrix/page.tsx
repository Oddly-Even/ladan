import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AlertTriangle, Check, Filter, KeyRound, Globe, ShieldCheck, Users } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { loadAccessMatrix, type AccessMatrixRow } from "@/lib/services/access-matrix";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services.matrix");
  return { title: t("metaTitle") };
}

/** Auth mode per row — how the caller on the other end proves who they are. */
const CREDENTIAL_ICON = {
  api_key: KeyRound,
  enterprise_oauth: ShieldCheck,
  none: Globe,
} as const;

/**
 * The access matrix — the audit answer to "who can reach what, through which
 * channel, under which restrictions".
 *
 * The grid is collections × channels, but a tick is deliberately NOT the whole
 * answer: a row also carries the content-tag slice, the capability ceiling, the
 * ABAC narrowing and the unmapped-user policy, because each of those can leave
 * a ticked space effectively unreachable. Revoked and out-of-sync channels stay
 * listed — "nobody, any more" is an answer, and dropping the row would read as
 * absence instead.
 */
export default async function AccessMatrixPage() {
  await requireCan("manage", "ApiKey");
  const t = await getTranslations("Services.matrix");

  const { spaces, rows, driftChecked } = await loadAccessMatrix();
  // Column-level confidentiality signal: a space whose embedding model fails
  // the clearance gate is flagged in its header regardless of grants.
  const clearances = await Promise.all(spaces.map((s) => collectionEmbeddingClearance(s.id)));
  const clearanceBySpace = new Map(spaces.map((s, i) => [s.id, clearances[i]!]));

  if (rows.length === 0 || spaces.length === 0) {
    return (
      <div className="px-6 py-6">
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      </div>
    );
  }

  return (
    <div className="grid gap-4 px-6 py-6">
      <div className="grid gap-1">
        <h1 className="text-foreground text-[16px] font-semibold tracking-[-0.01em]">
          {t("title")}
        </h1>
        <p className="text-muted-foreground max-w-[68ch] text-[12.5px]">{t("subtitle")}</p>
      </div>

      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-0 text-[12px]">
          <thead>
            <tr>
              <th className="bg-background sticky left-0 z-10 min-w-[20rem] border-b py-2 pr-3 text-left align-bottom font-medium">
                {t("deliveryColumn")}
              </th>
              {/* Rotated headers keep columns ~2.5rem wide, so dozens of spaces
                  fit before the pane needs to h-scroll. Name + slug live in the
                  tooltip since the rotated label truncates. */}
              {spaces.map((space) => {
                const clearance = clearanceBySpace.get(space.id);
                const blocked = clearance ? !clearance.ok : false;
                return (
                  <th key={space.id} className="w-10 border-b px-1 pb-2 font-medium">
                    <div className="flex h-36 flex-col items-center justify-end gap-1">
                      <Link
                        href={`/collections/${space.slug}`}
                        title={`${space.name} · ${space.slug}`}
                        className="hover:text-brand max-h-32 rotate-180 truncate underline-offset-4 [writing-mode:vertical-rl] hover:underline"
                      >
                        {space.name}
                      </Link>
                      {space.externallyManaged ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Globe
                                className="text-muted-foreground size-3 shrink-0"
                                strokeWidth={1.75}
                              />
                            }
                          />
                          <TooltipContent>{t("externallyManaged")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                      {blocked ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <AlertTriangle
                                className="text-warning size-3 shrink-0"
                                strokeWidth={1.75}
                              />
                            }
                          />
                          <TooltipContent>{t("clearanceBlocked")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <MatrixRow key={row.apiKeyId} row={row} spaces={spaces} />
            ))}
          </tbody>
        </table>
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px]">
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-success-muted/40 text-success inline-flex size-4 items-center justify-center rounded-full">
            <Check className="size-2.5" strokeWidth={2} aria-hidden />
          </span>
          {t("legendExplicit")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-surface-2 text-muted-foreground inline-flex size-4 items-center justify-center rounded-full">
            <Check className="size-2.5" strokeWidth={2} aria-hidden />
          </span>
          {t("legendUnrestricted")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Filter className="size-3" strokeWidth={1.75} aria-hidden />
          {t("legendNarrowed")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <AlertTriangle className="text-warning size-3" strokeWidth={1.75} aria-hidden />
          {t("legendClearance")}
        </span>
        {!driftChecked ? <span>{t("driftUnknown")}</span> : null}
      </div>
    </div>
  );
}

/**
 * One channel's reach. The header cell carries everything that narrows the
 * ticks to its right, so the row is readable as a sentence rather than as a
 * membership list.
 */
async function MatrixRow({
  row,
  spaces,
}: {
  row: AccessMatrixRow;
  spaces: { id: string; name: string }[];
}) {
  const t = await getTranslations("Services.matrix");
  const unrestricted = row.collectionIds === null;
  const sliced = (row.knowledgeTags?.length ?? 0) > 0;
  // A slice or an ABAC binding means a ticked space is reachable only in part.
  const narrowed = sliced || row.abacBindings > 0;
  const CredentialIcon = row.credentialMode ? CREDENTIAL_ICON[row.credentialMode] : null;

  return (
    <tr className={cn("group/row", row.revoked && "opacity-55")}>
      <th className="bg-background group-hover/row:bg-surface-1 sticky left-0 z-10 border-b py-2 pr-3 text-left align-top font-normal">
        <div className="grid gap-1">
          <span className="flex flex-wrap items-center gap-1.5">
            {row.service ? (
              <Link
                href={`/services/${row.service.slug}#channels`}
                className="text-foreground hover:text-brand max-w-[14rem] truncate font-medium underline-offset-4 hover:underline"
              >
                {row.service.name}
              </Link>
            ) : (
              <span className="text-foreground max-w-[14rem] truncate font-medium">
                {row.label}
              </span>
            )}
            {row.service === null ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge variant="outline" className="h-4 px-1 text-[10.5px]">
                      {t("standalone")}
                    </Badge>
                  }
                />
                <TooltipContent>{t("standaloneHint")}</TooltipContent>
              </Tooltip>
            ) : null}
            {CredentialIcon ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <CredentialIcon
                      className="text-muted-foreground size-3"
                      strokeWidth={1.75}
                      aria-label={t(`credentialMode.${row.credentialMode!}`)}
                    />
                  }
                />
                <TooltipContent>{t(`credentialMode.${row.credentialMode!}`)}</TooltipContent>
              </Tooltip>
            ) : null}
            {row.revoked ? (
              <Badge variant="outline" className="h-4 px-1 text-[10.5px]">
                {t("stateRevoked")}
              </Badge>
            ) : row.deliveryState === "outOfSync" ? (
              <Badge variant="warning" className="h-4 px-1 text-[10.5px]">
                {t("stateOutOfSync")}
              </Badge>
            ) : row.deliveryState === "waiting" ? (
              <Badge variant="outline" className="h-4 px-1 text-[10.5px]">
                {t("stateWaiting")}
              </Badge>
            ) : null}
          </span>

          {/* The narrowing axes — what makes a tick less than a whole space. */}
          <span className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px]">
            <span>
              {row.capabilities === null
                ? t("capabilitiesAll")
                : t("capabilitiesCount", { count: row.capabilities.length })}
            </span>
            {sliced ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="text-foreground inline-flex items-center gap-1">
                      <Filter className="size-2.5" strokeWidth={1.75} aria-hidden />
                      {row.knowledgeTags!.join(", ")}
                    </span>
                  }
                />
                <TooltipContent>{t("sliceHint")}</TooltipContent>
              </Tooltip>
            ) : null}
            {row.abacBindings > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="text-foreground inline-flex items-center gap-1">
                      <Users className="size-2.5" strokeWidth={1.75} aria-hidden />
                      {t("abacCount", { count: row.abacBindings })}
                      {row.unmappedUserAccess === "none" ? ` · ${t("unmappedNone")}` : ""}
                    </span>
                  }
                />
                <TooltipContent>{t("abacHint")}</TooltipContent>
              </Tooltip>
            ) : null}
          </span>
        </div>
      </th>
      {spaces.map((space) => {
        const inCeiling = unrestricted || row.collectionIds!.includes(space.id);
        if (!inCeiling) {
          return (
            <td
              key={space.id}
              className="group-hover/row:bg-surface-1 border-b px-1 py-2 text-center align-top"
            >
              <span aria-hidden className="text-faint select-none">
                —
              </span>
            </td>
          );
        }
        const label = narrowed
          ? t("cellReachesPartly", { delivery: row.label, space: space.name })
          : t("cellReaches", { delivery: row.label, space: space.name });
        const mark = (
          <span
            aria-label={label}
            className={cn(
              "inline-flex size-5 items-center justify-center rounded-full",
              unrestricted
                ? "text-muted-foreground bg-surface-2"
                : "text-success bg-success-muted/40",
            )}
          >
            {narrowed ? (
              <Filter className="size-2.5" strokeWidth={2} aria-hidden />
            ) : (
              <Check className="size-3" strokeWidth={2} aria-hidden />
            )}
          </span>
        );
        return (
          <td
            key={space.id}
            className="group-hover/row:bg-surface-1 border-b px-1 py-2 text-center align-top"
          >
            {row.service ? (
              <Link href={`/services/${row.service.slug}#knowledge`}>{mark}</Link>
            ) : (
              mark
            )}
          </td>
        );
      })}
    </tr>
  );
}
