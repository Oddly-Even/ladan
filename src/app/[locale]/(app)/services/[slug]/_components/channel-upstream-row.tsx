"use client";

import { useState, useTransition } from "react";
import { CircleCheck, CircleHelp, ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useFormatter, useNow, useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  acknowledgeServiceChannelReachAction,
  checkServiceChannelUpstreamAction,
  retryServiceChannelAction,
  unpublishServiceChannelAction,
} from "@/app/actions/services";
import type { UpstreamState, UpstreamSweepStats } from "@/lib/integrations/upstream-status";

/** A discovered side-attachment, serialized for the approval callout. */
export type DiscoveredReachItem = {
  id: string;
  name: string | null;
  kind: "space" | "assistant" | "personal_chat" | "server_duplicate";
};

const TONE: Record<UpstreamState, StatusTone> = {
  ok: "positive",
  target_missing: "negative",
  tools_detached: "negative",
  surface_missing: "negative",
  surface_disabled: "warning",
  extra_attachments: "warning",
  unauthorized: "negative",
  unreachable: "warning",
  unknown: "neutral",
};

/** The states where the destination genuinely lost something we provisioned. */
const FAULT = new Set<UpstreamState>(["target_missing", "tools_detached", "surface_missing"]);

/**
 * What the destination says about itself, next to what Ladan believes.
 *
 * The two remedies sit side by side deliberately: a missing MCP server in Eneo
 * is just as likely to be a deliberate removal as an accident, and Ladan cannot
 * tell which. Re-syncing reattaches it; unpublishing drops Ladan's record and
 * leaves the destination alone. Choosing for the operator would be guessing.
 */
export function ChannelUpstreamRow({
  slug,
  apiKeyId,
  state,
  detail,
  checkedAt,
  canSync,
  sweep,
  discovered,
  settingsHref,
  surfaceSettingsHref = null,
}: {
  slug: string;
  apiKeyId: string;
  state: UpstreamState;
  detail: string | null;
  checkedAt: string | null;
  /** False for a channel with no recorded destination to re-push. */
  canSync: boolean;
  /** How far the last sweep could see, when one has ever run. */
  sweep: UpstreamSweepStats | null;
  /** Discovered side-attachments awaiting the operator's decision. */
  discovered: DiscoveredReachItem[];
  /** The vendor's /integrations manage page — the key/connection remedy lives there. */
  settingsHref: string | null;
  /** The vendor page holding the switch behind `surface_disabled`, when the vendor has one. */
  surfaceSettingsHref?: string | null;
}) {
  const t = useTranslations("Services.detail.upstream");
  const format = useFormatter();
  // Pinned reference point: without it next-intl falls back to the render-time
  // clock, which differs between the server and client passes and warns.
  const now = useNow();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);

  function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    work()
      .then(() => {
        toast.success(success);
        startTransition(() => router.refresh());
      })
      .catch((err: unknown) => {
        toast.error(err instanceof Error ? err.message : t("failed"));
      })
      .finally(() => setBusy(false));
  }

  const disabled = busy || pending;
  const Icon = state === "ok" ? CircleCheck : state === "unknown" ? CircleHelp : TriangleAlert;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={TONE[state]}>{t(`state.${state}`)}</StatusBadge>
        {detail ? <span className="text-muted-foreground text-[12px]">{detail}</span> : null}
        <span className="text-muted-foreground text-[12px]">
          {/* A check triggered from this page yields a checkedAt NEWER than the
              pinned `now`, which would render future tense ("om 37 sekunder").
              Clamp to `now`: the freshest truthful claim is "just now". */}
          {checkedAt
            ? t("checkedAt", {
                time: format.relativeTime(
                  new Date(Math.min(new Date(checkedAt).getTime(), now.getTime())),
                  now,
                ),
              })
            : t("neverChecked")}
        </span>
        {/* How far the sweep could see — a clean answer over 3 spaces is a
            different claim than one over 40, so the scope is always stated. */}
        {sweep ? (
          <span className="text-muted-foreground text-[12px]">
            {t("extraScope", { count: sweep.sweptSpaces })}
            {sweep.truncated ? ` · ${t("extraTruncated")}` : ""}
          </span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() =>
            run(() => checkServiceChannelUpstreamAction(slug, apiKeyId), t("checkDone"))
          }
        >
          <RefreshCw className="size-3.5" aria-hidden />
          {t("checkNow")}
        </Button>
      </div>

      {FAULT.has(state) ? (
        <Callout
          variant="warning"
          icon={<Icon className="size-4" aria-hidden />}
          title={t(`fault.${state}.title`)}
        >
          <p>{t(`fault.${state}.body`)}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {canSync ? (
              <Button
                type="button"
                size="sm"
                disabled={disabled}
                onClick={() => run(() => retryServiceChannelAction(slug, apiKeyId), t("synced"))}
              >
                {t("resync")}
              </Button>
            ) : null}
            <InlineConfirm
              label={t("unpublish")}
              prompt={t("unpublishConfirm")}
              confirmLabel={t("unpublish")}
              cancelLabel={t("cancel")}
              destructive
              disabled={disabled}
              onConfirm={() =>
                run(() => unpublishServiceChannelAction(slug, apiKeyId), t("unpublished"))
              }
            />
          </div>
        </Callout>
      ) : null}

      {/* Switched off at the destination is neither a fault nor a decision of
          Ladan's: the vendor's own admin holds the switch, so the remedy is a
          link there. Once it is on, a re-sync (or the admin picking the server
          there) completes the wiring — so re-sync stays offered. */}
      {state === "surface_disabled" ? (
        <Callout
          variant="warning"
          icon={<Icon className="size-4" aria-hidden />}
          title={t("fault.surface_disabled.title")}
        >
          <p>{t("fault.surface_disabled.body")}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {surfaceSettingsHref ? (
              <a
                href={surfaceSettingsHref}
                target="_blank"
                rel="noreferrer"
                className="text-foreground inline-flex items-center gap-1 text-[12px] font-medium underline underline-offset-2"
              >
                {t("fault.surface_disabled.link")}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : null}
            {canSync ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => run(() => retryServiceChannelAction(slug, apiKeyId), t("synced"))}
              >
                {t("resync")}
              </Button>
            ) : null}
          </div>
        </Callout>
      ) : null}

      {/* Extra reach is a decision, not a fault: nothing is broken and re-sync
          fixes nothing. The operator either approves the found reach —
          adopting it into the channel's recorded list — or removes the
          attachment at the destination; Ladan never mutates a space it does
          not own, so removal happens over there. */}
      {state === "extra_attachments" && discovered.length > 0 ? (
        <Callout
          variant="warning"
          icon={<TriangleAlert className="size-4" aria-hidden />}
          title={t("fault.extra_attachments.title")}
        >
          <p>{t("fault.extra_attachments.body")}</p>
          <ul className="mt-2 grid gap-1">
            {discovered.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="font-medium">{item.name ?? item.id}</span>
                <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
                  {t(`extraKind.${item.kind}`)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <InlineConfirm
              label={t("extraAcknowledge")}
              prompt={t("extraAcknowledgeConfirm")}
              confirmLabel={t("extraAcknowledge")}
              cancelLabel={t("cancel")}
              disabled={disabled}
              onConfirm={() =>
                run(
                  () =>
                    acknowledgeServiceChannelReachAction(
                      slug,
                      apiKeyId,
                      discovered.map((item) => item.id),
                    ),
                  t("extraAcknowledged"),
                )
              }
            />
          </div>
        </Callout>
      ) : null}

      {state === "unauthorized" || state === "unreachable" ? (
        <p className="text-muted-foreground text-[12px]">
          {t(`fault.${state}.body`)}{" "}
          {settingsHref ? (
            <Link href={settingsHref} className="text-foreground underline underline-offset-2">
              {t("fault.settingsLink")}
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
